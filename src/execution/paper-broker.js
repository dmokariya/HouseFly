import crypto from 'node:crypto';
import { liquidationPrice } from '../backtest/costs.js';

const PAPER_LEVERAGE = 3;

export class BrokerError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'BrokerError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function fillPrice({ side, action, quote, slippageBps }) {
  const slip = slippageBps / 10_000;
  if (action === 'open') {
    return side === 'long' ? quote.ask * (1 + slip) : quote.bid * (1 - slip);
  }
  return side === 'long' ? quote.bid * (1 - slip) : quote.ask * (1 + slip);
}

/**
 * Simulated exchange. Every mutation is one SQLite transaction: wallet balances, ledger,
 * order, fill and position either all commit or none do. There is no live order path here.
 */
export function createPaperBroker({ db, repos, config, getQuote, logger }) {
  const costs = config.costs;

  function productFor(symbol) {
    const product = repos.market.getProduct(symbol);
    if (!product) throw new BrokerError('unknown_product', `unknown product ${symbol}`, 400);
    return product;
  }

  function quoteFor(symbol) {
    const quote = getQuote(symbol);
    if (!quote || !Number.isFinite(quote.mid) || quote.mid <= 0) {
      throw new BrokerError('quote_unavailable', `no price for ${symbol}`, 409);
    }
    return quote;
  }

  const openTx = db.transaction((intent) => {
    const product = productFor(intent.symbol);
    const quote = quoteFor(intent.symbol);
    const marketType = product.market_type;
    if (marketType === 'spot' && intent.side !== 'long') {
      throw new BrokerError('spot_long_only', 'spot positions are long-only', 409);
    }
    const slippageBps = costs[marketType]?.slippage_bps ?? 1;
    const price = fillPrice({ side: intent.side, action: 'open', quote, slippageBps });
    const depth = intent.side === 'long' ? quote.askSize : quote.bidSize;
    let qty = Number(intent.qty);
    let partial = false;
    if (Number.isFinite(depth) && depth > 0 && qty > depth) {
      qty = depth;
      partial = true;
    }
    if (!(qty > 0)) throw new BrokerError('zero_size', 'quantity resolves to zero', 409);

    const contractValue = marketType === 'perp' ? Number(product.contract_value) || 1 : 1;
    const notional = qty * contractValue * price;
    const fee = notional * (Number(product.taker_fee) || 0);
    const leverage = marketType === 'perp' ? Math.min(PAPER_LEVERAGE, config.riskLimits.max_leverage) : 1;
    const margin = marketType === 'perp' ? notional / leverage : notional;

    const usd = repos.wallet.get('USD') || { available: 0, reserved: 0 };
    if (marketType === 'perp') {
      if (margin + fee > usd.available + 1e-9) {
        throw new BrokerError('insufficient_margin', 'insufficient USD margin', 409, {
          required: margin + fee,
          available: usd.available,
        });
      }
    } else {
      const inr = repos.wallet.get('INR') || { available: 0 };
      if (notional + fee > inr.available + 1e-9) {
        throw new BrokerError('insufficient_cash', 'insufficient INR cash', 409, {
          required: notional + fee,
          available: inr.available,
        });
      }
    }

    const now = Date.now();
    const clientOrderId = `hf-${now.toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
    const orderId = repos.orders.insert({
      client_order_id: clientOrderId,
      ts: now,
      updated_at: now,
      mode: 'paper',
      market_type: marketType,
      symbol: intent.symbol,
      side: intent.side,
      order_type: 'market',
      qty,
      filled_qty: qty,
      price,
      avg_fill_price: price,
      state: 'filled',
      fee,
      reason: partial ? 'partial_fill_depth' : null,
      strategy_id: intent.strategyId || null,
      signal_id: intent.signalId || null,
      intent_json: JSON.stringify({ ...intent, partial }),
    });
    repos.orders.addFill(orderId, { qty, price, fee, ts: now });

    if (marketType === 'perp') {
      repos.wallet.reserve('USD', margin, { type: 'margin_reserve', refType: 'order', refId: orderId });
      repos.wallet.debit('USD', fee, { type: 'fee', refType: 'order', refId: orderId });
    } else {
      repos.wallet.debit('INR', notional + fee, { type: 'spot_buy', refType: 'order', refId: orderId });
      repos.wallet.credit(intent.contractSymbol || product.contract_unit_currency || intent.symbol.split('_')[0], qty, {
        type: 'spot_buy',
        refType: 'order',
        refId: orderId,
      });
    }

    const liquidation =
      marketType === 'perp'
        ? liquidationPrice({
            entry: price,
            side: intent.side,
            leverage,
            maintenanceMarginRate: 0.005,
          })
        : null;
    const positionId = repos.positions.create({
      mode: 'paper',
      market_type: marketType,
      symbol: intent.symbol,
      opened_at: now,
      strategy_id: intent.strategyId || null,
      signal_id: intent.signalId || null,
      side: intent.side,
      qty,
      entry_price: price,
      notional,
      margin,
      leverage,
      stop: Number(intent.stop) || null,
      target: Number(intent.target) || null,
      liquidation,
      regime: intent.regime || null,
      time_stop_hours: intent.timeStopHours ?? null,
      fees_entry: fee,
      spread_cost: qty * contractValue * Math.max(0, (quote.ask - quote.bid) / 2),
      slippage_cost: qty * contractValue * price * (slippageBps / 10_000),
      last_price: price,
      last_funding_ts: now,
      updated_at: now,
    });

    const order = repos.orders.get(orderId);
    repos.orders.setPosition(orderId, positionId);
    const position = repos.positions.get(positionId);
    logger.info('paper order filled', {
      orderId,
      positionId,
      symbol: intent.symbol,
      side: intent.side,
      qty,
      price,
      partial,
    });
    return { order, position, partial };
  });

  const closeTx = db.transaction((positionId, { reason = 'manual', actor = 'user' } = {}) => {
    const position = repos.positions.get(positionId);
    if (!position) throw new BrokerError('position_not_found', 'position not found', 404);
    if (position.status !== 'open') throw new BrokerError('position_closed', 'position already closed', 409);
    const product = productFor(position.symbol);
    const quote = quoteFor(position.symbol);
    const slippageBps = costs[position.market_type]?.slippage_bps ?? 1;
    const price = fillPrice({ side: position.side, action: 'close', quote, slippageBps });
    const contractValue = position.market_type === 'perp' ? Number(product.contract_value) || 1 : 1;
    const notional = position.qty * contractValue * price;
    const fee = notional * (Number(product.taker_fee) || 0);
    const gross =
      position.side === 'long'
        ? (price - position.entry_price) * position.qty * contractValue
        : (position.entry_price - price) * position.qty * contractValue;
    const net = gross - fee - (position.fees_entry || 0) - (position.funding_paid || 0);

    const now = Date.now();
    const clientOrderId = `hf-${now.toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
    const orderId = repos.orders.insert({
      client_order_id: clientOrderId,
      ts: now,
      updated_at: now,
      mode: 'paper',
      market_type: position.market_type,
      symbol: position.symbol,
      side: position.side === 'long' ? 'sell' : 'buy',
      order_type: 'market',
      qty: position.qty,
      filled_qty: position.qty,
      price,
      avg_fill_price: price,
      state: 'filled',
      fee,
      reason,
      strategy_id: position.strategy_id,
      signal_id: null,
      position_id: position.id,
      intent_json: JSON.stringify({ close: true, reason, actor }),
    });
    repos.orders.addFill(orderId, { qty: position.qty, price, fee, ts: now });

    if (position.market_type === 'perp') {
      repos.wallet.release('USD', position.margin, { type: 'margin_release', refType: 'position', refId: position.id });
      const pnl = gross - fee;
      if (pnl >= 0) {
        repos.wallet.credit('USD', pnl, { type: 'realized_pnl', refType: 'position', refId: position.id });
      } else {
        repos.wallet.debit(
          'USD',
          Math.abs(pnl),
          {
            type: 'realized_pnl',
            refType: 'position',
            refId: position.id,
            allowNegative: true,
          },
          { allowNegative: true },
        );
      }
    } else {
      const coin = product.contract_unit_currency || position.symbol.split('_')[0];
      repos.wallet.debit(coin, position.qty, { type: 'spot_sell', refType: 'position', refId: position.id });
      repos.wallet.credit('INR', notional - fee, { type: 'spot_sell', refType: 'position', refId: position.id });
    }

    repos.positions.close(position.id, {
      exitPrice: price,
      exitReason: reason,
      feesExit: fee,
      grossPnl: gross,
      netPnl: net,
      fundingPaid: position.funding_paid || 0,
      closedAt: now,
      spreadCost: (position.spread_cost || 0) + position.qty * contractValue * Math.max(0, (quote.ask - quote.bid) / 2),
      slippageCost: (position.slippage_cost || 0) + position.qty * contractValue * price * (slippageBps / 10_000),
    });
    logger.info('paper position closed', { positionId, reason, price, net });
    return repos.positions.get(position.id);
  });

  return {
    open: (intent) => openTx(intent),
    close: (positionId, options) => closeTx(positionId, options),
  };
}
