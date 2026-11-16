/**
 * Pure filtering rules applied to every strategy output before it becomes a shadow signal.
 * This is the same gate the execution engine will use later; keeping it pure makes the
 * reject reasons testable and identical between shadow and live.
 */
export function evaluateCandidate({ strategy, signal, context, duplicate = false }) {
  if (!signal || signal.action === 'none' || !signal.action) {
    return { kind: 'none', reason: signal?.reason || 'no_setup' };
  }
  if (!['long', 'short'].includes(signal.action)) {
    return { kind: 'reject', reason: 'invalid_side' };
  }
  if (!strategy.regimes.includes(context.regime?.regime)) {
    return { kind: 'reject', reason: 'regime_not_allowed' };
  }
  if (!strategy.marketTypes.includes(context.marketType)) {
    return { kind: 'reject', reason: 'market_type_not_allowed' };
  }
  if (context.marketType === 'spot' && signal.action === 'short') {
    return { kind: 'reject', reason: 'SKIPPED_SPOT_LONG_ONLY' };
  }
  if (!Number.isFinite(signal.entry) || !Number.isFinite(signal.stop)) {
    return { kind: 'reject', reason: 'invalid_levels' };
  }
  if (duplicate) {
    return { kind: 'duplicate', reason: 'already_signalled_bar' };
  }
  return { kind: 'signal', status: 'shadow' };
}

/**
 * Reduces accepted signals for one symbol. Opposite sides in the same evaluation are marked
 * as a conflict rather than silently choosing one; no order path exists in M4.
 */
export function detectConflict(signals) {
  const longs = signals.filter((signal) => signal.side === 'long');
  const shorts = signals.filter((signal) => signal.side === 'short');
  return longs.length > 0 && shorts.length > 0;
}
