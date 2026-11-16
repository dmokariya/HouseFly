import { TraderError } from './autotrader.js';

const ACTIONS = new Set(['exit', 'continue', 'manual']);

/**
 * Break mode: no new entries or scanning. Every open position must have a disposition
 * before Break starts. Exit Now closes it; Continue keeps automated exits; Manual stops
 * automated exits and allows close-only control.
 */
export function createBreakEngine({ repos, audit, execution, autoTrader, logger, notifier = null }) {
  function active() {
    return repos.break.active();
  }

  function status() {
    const session = active();
    const positions = execution.openPositionsView();
    if (!session) {
      return { active: false, positions: positions.map((position) => ({ ...position, disposition: null })) };
    }
    const dispositions = repos.break.dispositions(session.id);
    const map = new Map(dispositions.map((row) => [row.position_id, row.action]));
    return {
      active: true,
      session,
      positions: positions.map((position) => ({
        ...position,
        disposition: map.get(position.id) || null,
      })),
      dispositions,
    };
  }

  function start({ dispositions = [], actor = 'user' } = {}) {
    if (active()) return status();
    const positions = repos.positions.open();
    const byId = new Map(dispositions.map((row) => [Number(row.positionId), row.action]));
    const missing = positions.filter((position) => !ACTIONS.has(byId.get(position.id)));
    if (missing.length) {
      throw new TraderError(
        'DISPOSITIONS_REQUIRED',
        'Every open position needs an action before Break can start',
        409,
        { positions: missing.map((position) => position.id) },
      );
    }

    autoTrader.stop({ actor: 'break' });
    const sessionId = repos.break.start();
    const closed = [];
    try {
      for (const position of positions) {
        const action = byId.get(position.id);
        repos.break.addDisposition(sessionId, position.id, action);
        repos.positions.setBreakSession(position.id, sessionId);
        if (action === 'exit') {
          closed.push(execution.closePosition(position.id, 'break_exit', 'break'));
        } else {
          repos.positions.setManual(position.id, action === 'manual');
        }
      }
    } catch (err) {
      for (const position of positions) {
        repos.positions.setManual(position.id, false);
        repos.positions.setBreakSession(position.id, null);
      }
      repos.break.end(sessionId);
      throw new TraderError('EXIT_FAILED', `Break could not close a position: ${err.message}`, 409);
    }

    audit.append({
      actor,
      action: 'break_started',
      detail: { sessionId, dispositions: positions.length, closed: closed.length },
    });
    logger.info('break started', { sessionId, positions: positions.length, closed: closed.length });
    void notifier?.notify({
      severity: 'warning',
      category: 'break',
      title: 'Break active',
      body: `${positions.length} position(s) dispositioned; ${closed.length} closed. New entries stopped.`,
      data: { sessionId, closed: closed.length },
    });
    return status();
  }

  function resume({ actor = 'user' } = {}) {
    const session = active();
    if (!session) return status();
    const manual = repos.positions.open().filter((position) => position.manual);
    if (manual.length) {
      throw new TraderError(
        'MANUAL_POSITIONS_OPEN',
        'Close manual positions or return them to automated management before resuming',
        409,
        { positions: manual.map((position) => position.id) },
      );
    }
    for (const position of repos.positions.open()) {
      repos.positions.setManual(position.id, false);
      repos.positions.setBreakSession(position.id, null);
    }
    repos.break.end(session.id);
    audit.append({ actor, action: 'break_ended', detail: { sessionId: session.id } });
    logger.info('break ended', { sessionId: session.id });
    void notifier?.notify({
      severity: 'info',
      category: 'break',
      title: 'Break ended',
      body: 'AutoTrader stays off until you start it.',
      data: { sessionId: session.id },
    });
    return status();
  }

  return { active, status, start, resume };
}
