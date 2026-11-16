import test from 'node:test';
import assert from 'node:assert/strict';
import { bootstrap } from '../../src/bootstrap.js';
import { makeTempRoot, removeTempRoot } from '../helpers/temp-root.js';

test('edge evaluation scores a single paper trade but never promotes it', async (t) => {
  const root = makeTempRoot();
  const ctx = bootstrap({ rootDir: root, env: { NODE_ENV: 'test', HOUSEFLY_DISABLE_NETWORK: '1' } });
  t.after(async () => {
    ctx.scheduler.stop();
    ctx.db.close();
    await ctx.logger.close();
    removeTempRoot(root);
  });

  const now = Date.now();
  const positionId = ctx.repos.positions.create({
    mode: 'paper',
    market_type: 'perp',
    symbol: 'BTCUSD',
    opened_at: now - 3_600_000,
    strategy_id: 'S01',
    signal_id: null,
    side: 'long',
    qty: 1,
    entry_price: 100,
    notional: 100,
    margin: 33,
    leverage: 3,
    stop: 95,
    target: 110,
    liquidation: 90,
    regime: 'BULLISH',
    time_stop_hours: 48,
    fees_entry: 0.5,
    spread_cost: 0,
    slippage_cost: 0,
    last_price: 101,
    updated_at: now - 3_600_000,
  });
  ctx.repos.positions.close(positionId, {
    exitPrice: 101,
    exitReason: 'target',
    feesExit: 0.5,
    grossPnl: 1,
    netPnl: 0,
    closedAt: now,
    spreadCost: 0.2,
    slippageCost: 0.2,
  });

  const summary = ctx.edgeService.run();
  assert.equal(summary.paperCells, 1);
  const rows = ctx.repos.edge.latest();
  const cell = rows.find((row) => row.source === 'paper');
  assert.equal(cell.trades, 1);
  assert.equal(cell.state, 'shadow');
  assert.ok(cell.gateReasons.includes('insufficient_paper_trades'));
  assert.equal(ctx.repos.edge.promotions(10).length, 0);

  const idle = ctx.repos.edge.latestIdle();
  assert.equal(idle.find((row) => row.wallet === 'perp').active, true);
  assert.equal(idle.find((row) => row.wallet === 'spot').active, true);
});
