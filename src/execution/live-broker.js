import crypto from 'node:crypto';
import { BrokerError } from './paper-broker.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Delta live broker (gated). Mutations never auto-retry; every order has a client id and is
 * verified against exchange state. Protective stops are placed immediately after a fill;
 * if protection fails the position is closed and the error is surfaced.
 *
 * This path requires a trading-permission key and live arming; with the current read-only
 * key it is unreachable and is exercised by mock-exchange tests.
 */
export function createLiveBroker({ client, repos, gate, config, logger }) {
  async function fetchOrder(clientOrderId) {
    const res = await client.get(`/v2/orders/client_order_id/${encodeURIComponent(clientOrderId)}`);
    return res.data?.result || null;
  }

  async function waitForFill(clientOrderId, attempts = 10) {
    for (let i = 0; i < attempts; i += 1) {
      const order = await fetchOrder(clientOrderId);
      if (order && order.state === 'closed' && Number(order.average_fill_price) > 0) return order;
      if (order && order.state === 'cancelled') {
        throw new BrokerError('order_cancelled', 'order was cancelled', 409, { order });
      }
      await sleep(200);
    }
    throw new BrokerError('order_unknown', 'order state unknown after polling', 409, { clientOrderId });
  }

  async function open(intent) {
    const product = repos.market.getProduct(intent.symbol);
    if (!product) throw new BrokerError('unknown_product', `unknown product ${intent.symbol}`, 400);
    gate.assertCanTrade(product.market_type);
    const sizeNum =
      product.market_type === 'spot'
        ? Number(Number(intent.qty).toFixed(8))
        : Math.max(1, Math.round(Number(intent.qty)));
    const sizeStr =
      product.market_type === 'spot'
        ? sizeNum.toFixed(8).replace(/\.?0+$/, '')
        : String(sizeNum);
    const clientOrderId = `hf-live-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const side = intent.side === 'long' ? 'buy' : 'sell';
    await client.post('/v2/orders', {
      body: {
        product_id: product.id,
        size: sizeStr,
        side,
        order_type: 'market_order',
        client_order_id: clientOrderId,
        reduce_only: false,
      },
    });
    const order = await waitForFill(clientOrderId);
    const fillPrice = Number(order.average_fill_price);
    const contractValue = Number(product.contract_value) || 1;
    const notional = sizeNum * contractValue * fillPrice;
    const fee = Number(order.paid_commission || order.commission || 0);

    const orderId = repos.orders.insert({
      client_order_id: clientOrderId,
      ts: Date.now(),
      updated_at: Date.now(),
      mode: 'live',
      market_type: product.market_type,
      symbol: intent.symbol,
      side: intent.side,
      order_type: 'market',
      qty: sizeNum,
      filled_qty: sizeNum,
      price: fillPrice,
      avg_fill_price: fillPrice,
      state: 'filled',
      fee,
      reason: null,
      strategy_id: intent.strategyId || null,
      signal_id: intent.signalId || null,
      intent_json: JSON.stringify(intent),
    });
    repos.orders.addFill(orderId, { qty: sizeNum, price: fillPrice, fee });

    const positionId = repos.positions.create({
      mode: 'live',
      market_type: product.market_type,
      symbol: intent.symbol,
      opened_at: Date.now(),
      strategy_id: intent.strategyId || null,
      signal_id: intent.signalId || null,
      side: intent.side,
      qty: sizeNum,
      entry_price: fillPrice,
      notional,
      margin: notional / Math.min(config.riskLimits.max_leverage, 10),
      leverage: Math.min(config.riskLimits.max_leverage, 10),
      stop: Number(intent.stop) || null,
      target: Number(intent.target) || null,
      liquidation: null,
      regime: intent.regime || null,
      time_stop_hours: intent.timeStopHours ?? null,
      fees_entry: fee,
      spread_cost: 0,
      slippage_cost: 0,
      last_price: fillPrice,
      last_funding_ts: Date.now(),
      updated_at: Date.now(),
    });

    if (intent.stop) {
      try {
        await client.post('/v2/orders', {
          body: {
            product_id: product.id,
            size: sizeStr,
            side: intent.side === 'long' ? 'sell' : 'buy',
            order_type: 'market_order',
            stop_order_type: 'stop_loss_order',
            stop_price: String(intent.stop),
            reduce_only: true,
            client_order_id: `${clientOrderId}-sl`,
          },
        });
      } catch (err) {
        logger.error('live protection failed; closing position', {
          positionId,
          error: err.code || err.message,
        });
        try {
          await close(positionId, 'protection_failure');
        } catch (closeError) {
          logger.error('protection-failure close failed', { error: closeError.message });
        }
        throw new BrokerError('protection_failed', 'protective stop could not be placed', 409, {
          positionId,
        });
      }
    }

    repos.orders.setPosition(orderId, positionId);
    return { order: repos.orders.get(orderId), position: repos.positions.get(positionId), partial: false };
  }
  async function close(positionId, { reason = 'manual', actor = 'user' } = {}) {
    const position = repos.positions.get(positionId);
    if (!position) throw new BrokerError('position_not_found', 'position not found', 404);
    if (position.status !== 'open') throw new BrokerError('position_closed', 'position already closed', 409);
    if (position.mode !== 'live') throw new BrokerError('not_live_position', 'not a live position', 409);
    gate.assertCanTrade(position.market_type);
    const product = repos.market.getProduct(position.symbol);
    const clientOrderId = `hf-live-close-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    await client.post('/v2/orders', {
      body: {
        product_id: product.id,
        size:
          position.market_type === 'spot'
            ? Number(position.qty).toFixed(8).replace(/\.?0+$/, '')
            : String(Math.round(position.qty)),
        side: position.side === 'long' ? 'sell' : 'buy',
        order_type: 'market_order',
        reduce_only: true,
        client_order_id: clientOrderId,
      },
    });
    const order = await waitForFill(clientOrderId);
    const exitPrice = Number(order.average_fill_price);
    const fee = Number(order.paid_commission || 0);
    const contractValue = Number(product.contract_value) || 1;
    const gross =
      position.side === 'long'
        ? (exitPrice - position.entry_price) * position.qty * contractValue
        : (position.entry_price - exitPrice) * position.qty * contractValue;
    const net = gross - fee - (position.fees_entry || 0);
    const orderId = repos.orders.insert({
      client_order_id: clientOrderId,
      ts: Date.now(),
      updated_at: Date.now(),
      mode: 'live',
      market_type: position.market_type,
      symbol: position.symbol,
      side: position.side === 'long' ? 'sell' : 'buy',
      order_type: 'market',
      qty: position.qty,
      filled_qty: position.qty,
      price: exitPrice,
      avg_fill_price: exitPrice,
      state: 'filled',
      fee,
      reason,
      strategy_id: position.strategy_id,
      signal_id: null,
      position_id: position.id,
      intent_json: JSON.stringify({ close: true, reason, actor }),
    });
    repos.orders.addFill(orderId, { qty: position.qty, price: exitPrice, fee });
    repos.positions.close(position.id, {
      exitPrice,
      exitReason: reason,
      feesExit: fee,
      grossPnl: gross,
      netPnl: net,
      closedAt: Date.now(),
    });
    return repos.positions.get(position.id);
  }

  /**
   * Read-only reconciliation: exchange positions are the source of truth. Unknown local
   * positions are adopted; local positions missing on the exchange are marked unknown.
   */
  async function reconcile() {
    const res = await client.get('/v2/positions/margined');
    const exchange = res.data?.result || [];
    const exchangeByKey = new Map(
      exchange.map((position) => [
        `${position.product_symbol}|${Number(position.size) >= 0 ? 'long' : 'short'}`,
        position,
      ]),
    );
    const adopted = [];
    for (const position of exchange) {
      if (!Number(position.size)) continue;
      const key = `${position.product_symbol}|${Number(position.size) >= 0 ? 'long' : 'short'}`;
      const local = repos.positions
        .open()
        .find(
          (row) =>
            row.mode === 'live' &&
            row.symbol === position.product_symbol &&
            row.side === (Number(position.size) >= 0 ? 'long' : 'short'),
        );
      if (!local) {
        const id = repos.positions.create({
          mode: 'live',
          market_type: 'perp',
          symbol: position.product_symbol,
          opened_at: Number(position.created_at ? Date.parse(position.created_at) : Date.now()),
          strategy_id: null,
          signal_id: null,
          side: Number(position.size) >= 0 ? 'long' : 'short',
          qty: Math.abs(Number(position.size)),
          entry_price: Number(position.entry_price),
          notional: Math.abs(Number(position.size)) * Number(position.entry_price),
          margin: Number(position.margin) || 0,
          leverage: null,
          stop: null,
          target: null,
          liquidation: Number(position.liquidation_price) || null,
          regime: 'ORPHAN',
          time_stop_hours: null,
          fees_entry: 0,
          spread_cost: 0,
          slippage_cost: 0,
          last_price: Number(position.mark_price) || Number(position.entry_price),
          updated_at: Date.now(),
        });
        adopted.push(id);
        logger.warn('adopted orphan live position', { symbol: position.product_symbol, positionId: id });
      }
      exchangeByKey.delete(key);
    }

    const localLiveOpen = repos.positions
      .open()
      .filter((row) => row.mode === 'live' && row.market_type === 'perp');
    const missing = [];
    for (const local of localLiveOpen) {
      const existsOnExchange = exchange.some(
        (position) =>
          position.product_symbol === local.symbol &&
          (Number(position.size) >= 0 ? 'long' : 'short') === local.side &&
          Number(position.size) !== 0,
      );
      if (!existsOnExchange) {
        repos.positions.close(local.id, {
          exitPrice: local.last_price || local.entry_price,
          exitReason: 'reconciled_missing_on_exchange',
          feesExit: 0,
          grossPnl: 0,
          netPnl: 0,
          closedAt: Date.now(),
        });
        missing.push(local.id);
        logger.warn('closed local live position missing on exchange', {
          symbol: local.symbol,
          positionId: local.id,
        });
      }
    }

    let balances = null;
    try {
      balances = await syncBalances();
    } catch {
      // non-fatal during reconciliation
    }

    return {
      adopted,
      missing,
      balances,
      exchangePositions: exchange.length,
      unmatched: [...exchangeByKey.keys()],
    };
  }

  let liveBalancesCache = { at: 0, usd: null, inr: null };

  async function syncBalances() {
    try {
      const res = await client.get('/v2/wallet/balances', { auth: true });
      const list = res?.result || res?.data || (Array.isArray(res) ? res : []);
      let usdAvail = 0;
      let inrAvail = 0;
      for (const b of list) {
        const symbol = (b.asset_symbol || b.asset || '').toUpperCase();
        const avail = Number(b.available_balance || b.available || b.balance) || 0;
        if (['USD', 'USDT'].includes(symbol)) usdAvail += avail;
        if (symbol === 'INR') inrAvail += avail;
      }
      liveBalancesCache = {
        at: Date.now(),
        usd: { equity: usdAvail, available: usdAvail },
        inr: { equity: inrAvail, available: inrAvail },
      };
      return liveBalancesCache;
    } catch (err) {
      logger.warn('failed to sync live balances from Delta', { error: err.message });
      return null;
    }
  }

  function getLiveEquity(marketType) {
    if (marketType === 'perp') return liveBalancesCache.usd;
    return liveBalancesCache.inr;
  }

  return { open, close, reconcile, syncBalances, getLiveEquity };
}
