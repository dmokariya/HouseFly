import { BrokerError } from '../execution/paper-broker.js';

/**
 * Paper execution: sizes signals, respects the approved caps, opens/closes positions and
 * tracks MFE/MAE. No live order path is reachable from here.
 */
export function createExecutionService({ repos, broker, config, getQuote, connections, logger, notifier = null }) {
  const risk = config.riskLimits;
  let riskCheck = null;
  const fundingCache = new Map();

  function fundingRateFor(symbol, boundaryTs) {
    let entry = fundingCache.get(symbol);
    if (!entry || Date.now() - entry.at > 300_000) {
      entry = { at: Date.now(), rows: repos.market.getCandles(`FUNDING:${symbol}`, '1h', 400) };
      fundingCache.set(symbol, entry);
    }
    let rate = null;
    for (const row of entry.rows) {
      if (row.ts <= boundaryTs) rate = row.close;
      else break;
    }
    if (rate === null) rate = repos.market.getTicker(symbol)?.funding_rate ?? null;
    return rate;
  }

  function walletEquity(marketType) {
    if (repos.appState?.get?.('mode', 'paper') === 'live' && broker.getLiveEquity) {
      const live = broker.getLiveEquity(marketType);
      if (live && Number.isFinite(live.equity) && live.equity > 0) {
        return live;
      }
    }
    if (marketType === 'perp') {
      const usd = repos.wallet.get('USD') || { available: 0, reserved: 0 };
      return { equity: usd.available + usd.reserved, available: usd.available };
    }
    const inr = repos.wallet.get('INR') || { available: 0 };
    return { equity: inr.available, available: inr.available };
  }

  function sizeSignal(signal) {
    const product = repos.market.getProduct(signal.symbol);
    if (!product) return { ok: false, reason: 'unknown_product' };
    const quote = getQuote(signal.symbol);
    if (!quote) return { ok: false, reason: 'quote_unavailable' };
    const stop = Number(signal.stop);
    const entry = quote.mid;
    if (!Number.isFinite(stop)) return { ok: false, reason: 'invalid_stop' };
    if (signal.side === 'long' && stop >= entry) return { ok: false, reason: 'stop_above_entry' };
    if (signal.side === 'short' && stop <= entry) return { ok: false, reason: 'stop_below_entry' };
    const stopDistance = Math.abs(entry - stop);
    if (!(stopDistance > 0)) return { ok: false, reason: 'invalid_stop' };

    const { equity, available } = walletEquity(product.market_type);
    const riskAmount = equity * (risk.risk_per_trade_pct / 100);
    const maxNotional = equity * (risk.max_position_notional_pct / 100);
    const contractValue = product.market_type === 'perp' ? Number(product.contract_value) || 1 : 1;
    let qty = product.market_type === 'perp' ? riskAmount / (stopDistance * contractValue) : riskAmount / stopDistance;
    const capQty = maxNotional / (entry * contractValue);
    if (qty > capQty) qty = capQty;
    const notional = qty * entry * contractValue;
    if (!(qty > 0) || !(notional > 1)) return { ok: false, reason: 'size_too_small' };

    const leverage = product.market_type === 'perp' ? Math.min(3, risk.max_leverage) : 1;
    const margin = product.market_type === 'perp' ? notional / leverage : notional;
    const fee = notional * (Number(product.taker_fee) || 0);
    if (product.market_type === 'perp' && margin + fee > available + 1e-9) {
      return { ok: false, reason: 'insufficient_margin' };
    }
    if (product.market_type === 'spot' && margin + fee > available + 1e-9) {
      return { ok: false, reason: 'insufficient_cash' };
    }
    return {
      ok: true,
      product,
      quote,
      qty,
      notional,
      margin,
      leverage,
      entry,
      stop,
      target: signal.target ?? null,
      timeStopHours: signal.timeStopHours ?? signal.time_stop_hours ?? null,
    };
  }

  function openFromSignal(signal, { actor = 'autotrader' } = {}) {
    if (!signal) return { ok: false, reason: 'no_signal' };
    if (repos.positions.open().some((p) => p.symbol === signal.symbol)) {
      return { ok: false, reason: 'symbol_already_open' };
    }
    if (repos.positions.openCount() >= risk.max_concurrent_positions) {
      return { ok: false, reason: 'max_positions' };
    }
    const sized = sizeSignal(signal);
    if (!sized.ok) return sized;
    if (riskCheck) {
      const wallet = sized.product.market_type === 'spot' ? 'spot' : 'perp';
      const verdict = riskCheck({
        wallet,
        marketType: sized.product.market_type,
        symbol: signal.symbol,
        notional: sized.notional,
        strategyId: signal.strategy_id,
        quote: sized.quote,
      });
      if (!verdict.ok) return { ok: false, reason: verdict.reason, details: verdict };
    }
    try {
      const result = broker.open({
        symbol: signal.symbol,
        side: signal.side,
        qty: sized.qty,
        strategyId: signal.strategy_id,
        signalId: signal.id,
        stop: sized.stop,
        target: sized.target,
        regime: signal.regime,
        timeStopHours: sized.timeStopHours,
        actor,
      });
      connections?.subscribeTickers?.([signal.symbol]);
      void notifier?.notify({
        severity: 'info',
        category: 'trade',
        title: `${signal.symbol} ${signal.side} opened`,
        body: `${signal.strategy_id || 'manual'} · qty ${result.position.qty} @ ${result.position.entry_price}`,
        data: { positionId: result.position.id, strategyId: signal.strategy_id, mode: result.position.mode },
        dedupeKey: `entry-${result.position.id}`,
      });
      return { ok: true, ...result, sized };
    } catch (err) {
      if (err instanceof BrokerError) return { ok: false, reason: err.code, error: err.message };
      throw err;
    }
  }

  function closePosition(id, reason = 'manual', actor = 'user') {
    const position = broker.close(id, { reason, actor });
    void notifier?.notify({
      severity: position.net_pnl >= 0 ? 'info' : 'warning',
      category: 'trade',
      title: `${position.symbol} closed · ${position.net_pnl >= 0 ? '+' : ''}${position.net_pnl.toFixed(2)}`,
      body: `${reason} · ${position.strategy_id || 'manual'} · ${position.side} ${position.qty}`,
      data: { positionId: position.id, netPnl: position.net_pnl, reason },
      dedupeKey: `exit-${position.id}`,
    });
    return position;
  }

  function manage() {
    const closed = [];
    for (const position of repos.positions.open()) {
      const quote = getQuote(position.symbol);
      if (!quote) continue;
      const product = repos.market.getProduct(position.symbol);
      if (position.mode === 'paper' && position.market_type === 'perp') {
        const intervalMs = (Number(product?.funding_interval_seconds) || 28_800) * 1000;
        let last = position.last_funding_ts || position.opened_at;
        let boundary = Math.floor(last / intervalMs + 1) * intervalMs;
        const now = Date.now();
        while (boundary <= now) {
          const rate = fundingRateFor(position.symbol, boundary);
          if (rate !== null) {
            const contractValue = Number(product?.contract_value) || 1;
            const notional = position.qty * contractValue * quote.mid;
            const direction = position.side === 'long' ? 1 : -1;
            const cost = notional * (rate / 100) * direction;
            if (cost > 0) {
              repos.wallet.debit(
                'USD',
                cost,
                {
                  type: 'funding',
                  refType: 'position',
                  refId: position.id,
                  note: `funding ${rate}%`,
                  allowNegative: true,
                },
                { allowNegative: true },
              );
              repos.positions.addFunding(position.id, cost, boundary);
            } else if (cost < 0) {
              repos.wallet.credit('USD', -cost, {
                type: 'funding',
                refType: 'position',
                refId: position.id,
                note: `funding ${rate}%`,
              });
              repos.positions.addFunding(position.id, cost, boundary);
            } else {
              repos.positions.addFunding(position.id, 0, boundary);
            }
          }
          boundary += intervalMs;
        }
      }
      const contractValue =
        position.market_type === 'perp'
          ? Number(repos.market.getProduct(position.symbol)?.contract_value) || 1
          : 1;
      const favorable =
        position.side === 'long'
          ? quote.mid >= position.entry_price
            ? quote.mid
            : position.entry_price
          : quote.mid <= position.entry_price
            ? quote.mid
            : position.entry_price;
      const adverse =
        position.side === 'long'
          ? Math.min(quote.mid, position.entry_price)
          : Math.max(quote.mid, position.entry_price);
      const mfePct = Math.max(
        position.mfe_pct || 0,
        ((favorable - position.entry_price) / position.entry_price) * 100,
      );
      const maePct = Math.min(
        position.mae_pct || 0,
        ((adverse - position.entry_price) / position.entry_price) * 100,
      );
      repos.positions.mark(position.id, { lastPrice: quote.mid, mfePct, maePct });
      if (position.manual) continue;

      const long = position.side === 'long';
      let reason = null;
      if (position.market_type === 'perp' && position.liquidation) {
        if ((long && quote.mid <= position.liquidation) || (!long && quote.mid >= position.liquidation)) {
          reason = 'liquidation';
        }
      }
      if (!reason && position.stop) {
        if ((long && quote.mid <= position.stop) || (!long && quote.mid >= position.stop)) reason = 'stop';
      }
      if (!reason && position.target) {
        if ((long && quote.mid >= position.target) || (!long && quote.mid <= position.target)) reason = 'target';
      }
      if (!reason && position.time_stop_hours) {
        if (Date.now() - position.opened_at >= position.time_stop_hours * 3_600_000) reason = 'time';
      }
      if (reason) {
        try {
          closed.push(closePosition(position.id, reason, 'position_manager'));
        } catch (err) {
          logger.warn('paper exit failed', { positionId: position.id, error: err.message });
        }
      }
    }
    return closed;
  }

  function unrealized(position, quote) {
    const contractValue =
      position.market_type === 'perp'
        ? Number(repos.market.getProduct(position.symbol)?.contract_value) || 1
        : 1;
    const direction = position.side === 'long' ? 1 : -1;
    return (quote.mid - position.entry_price) * position.qty * contractValue * direction;
  }

  function openPositionsView() {
    return repos.positions.open().map((position) => {
      const quote = getQuote(position.symbol);
      const mark = quote?.mid ?? position.last_price ?? position.entry_price;
      const pnl = quote ? unrealized(position, quote) : 0;
      const investment = position.margin || position.notional;
      return {
        ...position,
        mark,
        unrealized_pnl: pnl,
        roi_pct: investment ? (pnl / investment) * 100 : null,
        age_seconds: Math.round((Date.now() - position.opened_at) / 1000),
      };
    });
  }

  const IST_OFFSET_MS = 5.5 * 3_600_000;
  const DAY_MS = 86_400_000;

  function istDayStart(now = Date.now()) {
    return Math.floor((now + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS;
  }

  function pnlSummary(mode = null) {
    const activeMode = mode || (repos.appState?.get?.('mode', 'paper') ?? 'paper');
    const dayStart = istDayStart();
    const rows = repos.positions.pnlByMarket(dayStart, activeMode);
    const open = openPositionsView().filter((p) => (p.mode || 'paper') === activeMode);
    const blank = {
      currency: 'USD',
      today: 0,
      todayTrades: 0,
      allTimeRealized: 0,
      trades: 0,
      openUnrealized: 0,
      allTime: 0,
    };
    const perp = { ...blank, currency: 'USD' };
    const spot = { ...blank, currency: 'INR' };
    for (const row of rows) {
      const target = row.market_type === 'spot' ? spot : perp;
      target.today = Number(row.today_realized) || 0;
      target.todayTrades = Number(row.today_trades) || 0;
      target.allTimeRealized = Number(row.realized) || 0;
      target.trades = Number(row.trades) || 0;
    }
    for (const position of open) {
      const target = position.market_type === 'spot' ? spot : perp;
      target.openUnrealized += Number(position.unrealized_pnl) || 0;
    }
    perp.allTime = perp.allTimeRealized + perp.openUnrealized;
    spot.allTime = spot.allTimeRealized + spot.openUnrealized;
    return {
      asOf: Date.now(),
      dayStart,
      timezone: 'Asia/Kolkata',
      perp,
      spot,
      note: 'Realized P&L from all closed trades (strategy + manual). All-time adds open unrealized. USD and INR are never converted.',
    };
  }

  function walletSummary() {
    const usd = repos.wallet.get('USD') || { available: 0, reserved: 0 };
    const inr = repos.wallet.get('INR') || { available: 0, reserved: 0 };
    const coins = repos.wallet
      .all()
      .filter((row) => !['USD', 'INR'].includes(row.asset))
      .map((row) => {
        const quote = getQuote(`${row.asset}_INR`) || null;
        const price = quote?.mid ?? null;
        return {
          asset: row.asset,
          qty: row.available,
          price_inr: price,
          value_inr: price ? price * row.available : null,
        };
      });
    const open = openPositionsView();
    const perpUnrealized = open
      .filter((position) => position.market_type === 'perp')
      .reduce((sum, position) => sum + position.unrealized_pnl, 0);
    const spotUnrealized = open
      .filter((position) => position.market_type === 'spot')
      .reduce((sum, position) => sum + position.unrealized_pnl, 0);
    const coinValue = coins.reduce((sum, coin) => sum + (coin.value_inr || 0), 0);
    return {
      usd: { available: usd.available, reserved: usd.reserved, equity: usd.available + usd.reserved + perpUnrealized },
      inr: { available: inr.available, equity: inr.available + coinValue + spotUnrealized },
      coins,
      perpUnrealized,
      spotUnrealized,
      openPositions: open.length,
      tdsWarning: 'Spot TDS is not modelled; live spot proceeds would be lower.',
      simulation: true,
    };
  }

  return {
    sizeSignal,
    openFromSignal,
    closePosition,
    manage,
    openPositionsView,
    walletSummary,
    pnlSummary,
    unrealized,
    getLiveEquity: (marketType) => broker.getLiveEquity?.(marketType),
    syncLiveBalances: () => broker.syncBalances?.(),
    setRiskCheck: (fn) => {
      riskCheck = fn;
    },
  };
}
