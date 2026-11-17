export class PowerError extends Error {
  constructor(code, message, status = 409, details = {}) {
    super(message);
    this.name = 'PowerError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/**
 * Power state machine.
 *
 * PowerStation starts/stops the OS process. In-app Power starts/stops all background
 * work (timers, WebSockets, market sync — none of which exist while Power is OFF).
 * The HTTP dashboard keeps serving in both states.
 *
 * Boot policy: Power always starts OFF. A crash must never silently resume trading.
 */
export function createPowerEngine({
  appState,
  audit,
  positions,
  scheduler,
  logger,
  safeMode = false,
  onPowerOn = null,
  onPowerOff = null,
}) {
  const state = {
    power: 'off',
    autoTrader: 'off',
    mode: 'paper',
    safeMode: Boolean(safeMode),
    since: Date.now(),
    bootedAt: Date.now(),
  };

  function persist() {
    appState.set('power', state.power);
    appState.set('auto_trader', state.autoTrader);
    appState.set('mode', state.mode);
  }

  function snapshot() {
    return {
      power: state.power,
      autoTrader: state.autoTrader,
      mode: state.mode,
      safeMode: state.safeMode,
      since: state.since,
      bootedAt: state.bootedAt,
      openPositions: positions.openCount(),
      scheduler: scheduler.snapshot(),
    };
  }

  return {
    boot() {
      const savedMode = appState.get('mode', 'paper');
      state.mode = savedMode === 'live' ? 'paper' : savedMode; // live can never boot silently
      state.power = 'off';
      // AutoTrader is a user intent, not a boot default. It stays ON across restarts
      // until the user turns it off; power/break/risk gates still block entries.
      state.autoTrader = appState.get('auto_trader', 'off') === 'on' ? 'on' : 'off';
      state.since = Date.now();
      persist();
      audit.append({
        actor: 'system',
        action: 'app_boot',
        subject: 'power',
        detail: { power: state.power, mode: state.mode, autoTrader: state.autoTrader, safeMode: state.safeMode },
      });
      logger.info('boot state', { power: state.power, mode: state.mode, safeMode: state.safeMode });
      return snapshot();
    },

    on({ actor = 'user' } = {}) {
      if (state.safeMode) {
        throw new PowerError(
          'SAFE_MODE',
          'Power ON is blocked: the risk-limit file does not match the approved hash.',
          409,
          { safeMode: true },
        );
      }
      if (state.power === 'on') return snapshot();
      state.power = 'on';
      state.since = Date.now();
      persist();
      scheduler.start();
      if (onPowerOn) {
        Promise.resolve(onPowerOn()).catch((err) =>
          logger.error('power-on services failed', { error: err.message }),
        );
      }
      audit.append({ actor, action: 'power_on', subject: 'power', detail: { mode: state.mode } });
      logger.info('power on', { mode: state.mode });
      return snapshot();
    },

    off({ actor = 'user', acknowledgeProtectiveOrders = false } = {}) {
      if (state.power === 'off') return snapshot();
      const openPositions = positions.openCount();
      if (openPositions > 0 && !acknowledgeProtectiveOrders) {
        throw new PowerError(
          'POSITIONS_OPEN',
          'Power OFF is blocked while positions are open. Close them, or acknowledge that ' +
            'exchange-side protective orders remain and local management will stop.',
          409,
          { openPositions },
        );
      }
      state.power = 'off';
      state.since = Date.now();
      persist();
      scheduler.stop();
      if (onPowerOff) {
        try {
          onPowerOff();
        } catch (err) {
          logger.error('power-off services failed', { error: err.message });
        }
      }
      audit.append({
        actor,
        action: 'power_off',
        subject: 'power',
        detail: { openPositions, acknowledgeProtectiveOrders: Boolean(acknowledgeProtectiveOrders) },
      });
      logger.info('power off', { openPositions });
      return snapshot();
    },

    snapshot,
  };
}
