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
 * Live trading is a multi-key gate:
 *   DELTA_LIVE_TRADING_ENABLED=true + trading-capable key + explicit UI arming
 *   (+ spot fractional sizing verified before spot live).
 * The read-only key and the environment flag keep this closed in normal operation.
 */
export function createLiveGate({ client, config, appState, audit, logger, notifier = null }) {
  const envFlag = Boolean(config.envSummary?.liveTradingFlag);

  function status() {
    const armed = appState.get('live_armed', 'off') === 'on';
    const permission = appState.get('key_permission', 'unknown');
    const spotVerified = appState.get('spot_live_verified', 'off') === 'on';
    const blockers = [];
    if (!envFlag) blockers.push('env_flag_off');
    if (!armed) blockers.push('not_armed');
    if (permission !== 'trading') blockers.push('key_not_trading');
    return {
      envFlag,
      armed,
      keyPermission: permission,
      spotVerified,
      blockers,
      canTrade: blockers.length === 0,
    };
  }

  async function probePermission() {
    try {
      await client.post('/v2/orders', {
        body: {
          product_id: 27,
          size: '0.00000001',
          side: 'buy',
          order_type: 'limit_order',
          limit_price: '0.00000001',
          client_order_id: `hf-probe-${Date.now()}`,
        },
      });
      return 'unexpected_accept';
    } catch (err) {
      const code = String(err.code || '');
      if (/unauthor|invalid_api_key|ip_not_whitelisted|forbidden/i.test(code)) return 'read_only';
      if (/size|price|band|invalid|min|max|leverage|margin|order/i.test(code)) return 'trading';
      return 'unknown';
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
    const permission = await probePermission();
    appState.set('key_permission', permission);
    if (permission !== 'trading') {
      appState.set('live_armed', 'off');
      throw new LiveGateError(
        'KEY_NOT_TRADING',
        'The configured key cannot place orders (read-only or unverified)',
        409,
        { permission },
      );
    }
    appState.set('live_armed', 'on');
    audit.append({ actor, action: 'live_armed', detail: { permission } });
    void notifier?.notify({
      severity: 'critical',
      category: 'live',
      title: 'Live trading armed',
      body: 'The live gate is open. Real orders are possible after switching mode to LIVE.',
    });
    logger.warn('live armed', { actor });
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

  return { status, arm, disarm, probePermission, assertCanTrade };
}
