export class LiveGateError extends Error {
  constructor(code, message, status = 409, details = {}) {
    super(message);
    this.name = 'LiveGateError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/**
 * Authentication probe. Delta has no permission-introspection endpoint, and HouseFly must
 * never prove a key can trade by submitting a live order. A signed GET that only needs
 * account access is the safe test: success proves the key/secret/signature work; the
 * exchange remains the final authority on order placement.
 */
const KEY_PROBE_PATH = '/v2/wallet/balances';

/**
 * Exact Delta error codes that mean "this key was rejected or is not authenticated".
 * Matching is by whole code only — never by substring. In particular `invalid_signature`,
 * `invalid_api_key` and `invalid_ip...` must never be read as evidence of trading access.
 */
const AUTH_REJECTION_CODES = new Set([
  'unauthorized_api_access',
  'invalid_api_key',
  'invalid_signature',
  'signature_mismatch',
  'signature_expired',
  'invalid_timestamp',
  'timestamp_expired',
  'ip_not_whitelisted_for_api_key',
  'forbidden',
  'credentials_missing',
  'account_suspended',
  'api_key_expired',
  'http_401',
  'http_403',
]);

/**
 * Live trading is a multi-key gate:
 *   DELTA_LIVE_TRADING_ENABLED=true + authenticated key + explicit UI arming
 *   (+ spot fractional sizing verified before spot live).
 * Arming never places an order; it verifies authentication with a read-only GET.
 */
export function createLiveGate({ client, config, appState, audit, logger, notifier = null }) {
  const envFlag = Boolean(config.envSummary?.liveTradingFlag);

  function status() {
    const armed = appState.get('live_armed', 'off') === 'on';
    // `key_access` is written only by an explicit arm attempt. The legacy
    // `key_permission` value is deliberately ignored: it may have come from the old
    // order-probe heuristic and must not be trusted.
    const keyVerified = appState.get('key_access', 'unknown') === 'authenticated';
    const spotVerified = appState.get('spot_live_verified', 'off') === 'on';
    const blockers = [];
    if (!envFlag) blockers.push('env_flag_off');
    if (!armed) blockers.push('not_armed');
    if (!keyVerified) blockers.push('key_not_verified');
    return {
      envFlag,
      armed,
      keyPermission: keyVerified ? 'authenticated' : 'unknown',
      keyVerified,
      spotVerified,
      blockers,
      canTrade: blockers.length === 0,
    };
  }

  async function verifyKeyAccess() {
    try {
      await client.get(KEY_PROBE_PATH, { auth: true });
      return { access: 'authenticated', code: null, authError: false };
    } catch (err) {
      const code = String(err?.code ?? '').toLowerCase();
      return {
        access: AUTH_REJECTION_CODES.has(code) ? 'rejected' : 'unverified',
        code: code || 'unknown',
        authError: AUTH_REJECTION_CODES.has(code),
      };
    }
  }

  async function arm({ typed, actor = 'user' } = {}) {
    if (typed !== 'ARM LIVE') {
      throw new LiveGateError('CONFIRMATION_REQUIRED', 'Type ARM LIVE to confirm', 409);
    }
    if (!envFlag) {
      throw new LiveGateError(
        'ENV_FLAG_OFF',
        'DELTA_LIVE_TRADING_ENABLED must be true in .env before arming',
        409,
      );
    }
    // Verify only that the key authenticates. Never probe order permission by placing
    // an order, however small: the exchange accepting it would be a real live trade.
    const probe = await verifyKeyAccess();
    const verified = probe.access === 'authenticated';
    appState.set('key_access', verified ? 'authenticated' : 'unknown');
    if (!verified) {
      appState.set('live_armed', 'off');
      throw new LiveGateError(
        'KEY_NOT_VERIFIED',
        probe.authError
          ? `Delta rejected the configured key (${probe.code}); live trading stays closed`
          : `Could not authenticate the configured key (${probe.code}); live trading stays closed`,
        409,
        { code: probe.code, probe: KEY_PROBE_PATH },
      );
    }
    appState.set('live_armed', 'on');
    audit.append({
      actor,
      action: 'live_armed',
      detail: { keyAccess: 'authenticated', probe: KEY_PROBE_PATH },
    });
    void notifier?.notify({
      severity: 'critical',
      category: 'live',
      title: 'Live trading armed',
      body: 'The live gate is open. Real orders are possible after switching mode to LIVE.',
    });
    logger.warn('live armed', { actor, probe: KEY_PROBE_PATH });
    return status();
  }

  function disarm({ actor = 'user' } = {}) {
    appState.set('live_armed', 'off');
    audit.append({ actor, action: 'live_disarmed' });
    void notifier?.notify({
      severity: 'warning',
      category: 'live',
      title: 'Live trading disarmed',
      body: 'New live orders are blocked.',
    });
    return status();
  }

  function assertCanTrade(marketType = 'perp') {
    const state = status();
    if (!state.canTrade) {
      throw new LiveGateError('LIVE_GATE_BLOCKED', 'Live trading gate is closed', 409, {
        blockers: state.blockers,
      });
    }
    if (marketType === 'spot' && !state.spotVerified) {
      throw new LiveGateError(
        'SPOT_LIVE_UNVERIFIED',
        'Fractional spot order sizing is not verified for live trading',
        409,
      );
    }
  }

  return {
    status,
    arm,
    disarm,
    verifyKeyAccess,
    // Deprecated name kept for callers from before the safe probe; it no longer places
    // an order and returns the access result, not a permission label.
    probePermission: verifyKeyAccess,
    assertCanTrade,
  };
}
