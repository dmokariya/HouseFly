import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_UNIVERSE, scoreUniverse } from '../../src/market/universe.js';

const limits = {
  weights: { liquidity: 0.35, spread: 0.2, fee: 0.15, volatility: 0.15, funding: 0.1, history: 0.05 },
  perp: {
    max_eligible: 1,
    watch: 2,
    min_turnover_usd_24h: 1_000_000,
    max_spread_bps: 10,
    min_depth_usd: 5_000,
    max_round_trip_fee_bps: 10,
    max_funding_bps_per_8h: 10,
    min_history_days: 60,
  },
  spot: {
    max_eligible: 2,
    min_turnover_inr_24h: 5_000_000,
    max_spread_bps: 25,
    min_depth_inr: 500_000,
    max_fee_bps_per_side: 10,
    min_history_days: 60,
  },
  volatility_target_pct: 1.5,
};

function product(overrides) {
  return {
    symbol: 'BTCUSD',
    market_type: 'perp',
    tradeable: 1,
    taker_fee: 0.0005,
    contract_value: '0.001',
    ...overrides,
  };
}

function ticker(overrides) {
  return {
    best_bid: 100,
    best_ask: 100.005,
    bid_size: 100_000,
    ask_size: 100_000,
    price: 100,
    turnover_usd: 50_000_000,
    funding_rate: 0.01,
    ...overrides,
  };
}

function stats(days = 90, atrPct = 1.5) {
  return new Map([
    ['BTCUSD', { days, atrPct }],
    ['ETHUSD', { days, atrPct }],
    ['BTC_INR', { days, atrPct }],
  ]);
}

test('passes liquid perps, records reasons for failures and applies rank cap', () => {
  const products = [
    product({ symbol: 'BTCUSD' }),
    product({ symbol: 'ETHUSD' }),
    product({ symbol: 'ILLQUSD', contract_value: '0.001' }),
  ];
  const tickers = new Map([
    ['BTCUSD', ticker()],
    ['ETHUSD', ticker({ turnover_usd: 20_000_000 })],
    ['ILLQUSD', ticker({ turnover_usd: 10_000 })],
  ]);
  const rows = scoreUniverse({ products, tickers, candleStats: stats(), limits });
  const btc = rows.find((row) => row.symbol === 'BTCUSD');
  const eth = rows.find((row) => row.symbol === 'ETHUSD');
  const illq = rows.find((row) => row.symbol === 'ILLQUSD');

  assert.equal(btc.eligible, true);
  assert.ok(btc.score > eth.score);
  assert.equal(eth.eligible, false);
  assert.ok(eth.reasons.some((reason) => reason.gate === 'rank'));
  assert.equal(illq.eligible, false);
  assert.ok(illq.reasons.some((reason) => reason.gate === 'turnover_usd'));
});

test('history gate keeps a fresh instrument out of the universe', () => {
  const products = [product({ symbol: 'BTCUSD' })];
  const tickers = new Map([['BTCUSD', ticker()]]);
  const rows = scoreUniverse({
    products,
    tickers,
    candleStats: new Map([['BTCUSD', { days: 10, atrPct: 1.2 }]]),
    limits,
  });
  assert.equal(rows[0].eligible, false);
  assert.ok(rows[0].reasons.some((reason) => reason.gate === 'history_days'));
});

test('spot gates apply INR turnover, fee per side and depth', () => {
  const products = [
    product({ symbol: 'BTC_INR', market_type: 'spot', taker_fee: 0.001, contract_value: '1' }),
  ];
  const tickers = new Map([
    [
      'BTC_INR',
      ticker({
        price: 5_000_000,
        best_bid: 5_000_000,
        best_ask: 5_002_500,
        bid_size: 0.05,
        ask_size: 0.05,
        turnover_usd: 20_000_000,
        turnover_inr: 20_000_000,
        funding_rate: null,
      }),
    ],
  ]);
  const rows = scoreUniverse({
    products,
    tickers,
    candleStats: new Map([['BTC_INR', { days: 90, atrPct: 1.0 }]]),
    limits,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].eligible, true);
  assert.equal(rows[0].market_type, 'spot');
});

test('backtest profitability raises the universe score and is exposed as a metric', () => {
  const products = [product({ symbol: 'BTCUSD' })];
  const tickers = new Map([['BTCUSD', ticker()]]);
  const weighted = {
    ...limits,
    weights: { ...limits.weights, profitability: 0.13 },
  };
  const profitable = scoreUniverse({
    products,
    tickers,
    candleStats: stats(),
    limits: weighted,
    profitability: new Map([['BTCUSD', { trades: 20, net_pnl: 200, expectancy: 10 }]]),
  });
  const losing = scoreUniverse({
    products,
    tickers,
    candleStats: stats(),
    limits: weighted,
    profitability: new Map([['BTCUSD', { trades: 20, net_pnl: -200, expectancy: -10 }]]),
  });
  assert.ok(profitable[0].score > losing[0].score);
  assert.ok(profitable[0].metrics.expectancyPct > 0);
  assert.ok(losing[0].metrics.expectancyPct < 0);
  assert.ok(profitable[0].metrics.profitabilityScore > 0.5);
  assert.ok(losing[0].metrics.profitabilityScore < 0.5);
  assert.equal(profitable[0].metrics.profitTrades, 20);
  assert.equal(profitable[0].metrics.backtestNetPnl, 200);
});

test('symbols without backtest history receive a neutral profitability score', () => {
  const products = [product({ symbol: 'BTCUSD' })];
  const tickers = new Map([['BTCUSD', ticker()]]);
  const weighted = { ...limits, weights: { ...limits.weights, profitability: 0.13 } };
  const rows = scoreUniverse({ products, tickers, candleStats: stats(), limits: weighted });
  assert.equal(rows[0].metrics.expectancyPct, null);
  assert.equal(rows[0].metrics.profitabilityScore, 0.5);
});


test('default gates admit realistic wider perp and INR spot liquidity', () => {
  const perpProduct = product({ symbol: 'WIDEUSD' });
  const perpTicker = ticker({
    symbol: 'WIDEUSD',
    best_bid: 100,
    best_ask: 100.1,
    bid_size: 5000,
    ask_size: 5000,
    price: 100,
    turnover_usd: 600_000,
  });
  const perpRows = scoreUniverse({
    products: [perpProduct],
    tickers: new Map([['WIDEUSD', perpTicker]]),
    candleStats: new Map([['WIDEUSD', { days: 90, atrPct: 1.5 }]]),
    limits: DEFAULT_UNIVERSE,
  });
  assert.equal(perpRows[0].eligible, true);

  const spotProduct = product({
    symbol: 'WIDE_INR',
    market_type: 'spot',
    taker_fee: 0.001,
    contract_value: '1',
  });
  const spotTicker = ticker({
    symbol: 'WIDE_INR',
    price: 1000,
    best_bid: 997.5,
    best_ask: 1002.5,
    bid_size: 100,
    ask_size: 100,
    turnover_usd: 200_000,
    turnover_inr: 700_000,
    funding_rate: null,
  });
  const spotRows = scoreUniverse({
    products: [spotProduct],
    tickers: new Map([['WIDE_INR', spotTicker]]),
    candleStats: new Map([['WIDE_INR', { days: 90, atrPct: 1.0 }]]),
    limits: DEFAULT_UNIVERSE,
  });
  assert.equal(spotRows[0].eligible, true);
});


test('hard-gate passers below the quality floor are watch-only', () => {
  const rows = scoreUniverse({
    products: [product({ symbol: 'THINUSD' })],
    tickers: new Map([
      [
        'THINUSD',
        ticker({
          best_bid: 100,
          best_ask: 100.1,
          bid_size: 5000,
          ask_size: 5000,
          price: 100,
          turnover_usd: 250_000,
        }),
      ],
    ]),
    candleStats: new Map([['THINUSD', { days: 90, atrPct: 1.5 }]]),
    limits: DEFAULT_UNIVERSE,
  });
  assert.equal(rows[0].eligible, false);
  assert.equal(rows[0].watch, true);
  assert.ok(rows[0].reasons.some((reason) => reason.gate === 'watch_only'));
});

test('history is tiered: 14-day hard gate, 30-day eligible floor', () => {
  const base = {
    products: [product({ symbol: 'NEWUSD' })],
    tickers: new Map([
      [
        'NEWUSD',
        ticker({
          best_bid: 100,
          best_ask: 100.1,
          bid_size: 5000,
          ask_size: 5000,
          price: 100,
          turnover_usd: 600_000,
        }),
      ],
    ]),
    limits: DEFAULT_UNIVERSE,
  };
  const young = scoreUniverse({
    ...base,
    candleStats: new Map([['NEWUSD', { days: 20, atrPct: 1.5 }]]),
  });
  assert.equal(young[0].eligible, false);
  assert.equal(young[0].watch, true);
  assert.ok(young[0].reasons.some((reason) => reason.gate === 'watch_only'));

  const established = scoreUniverse({
    ...base,
    candleStats: new Map([['NEWUSD', { days: 45, atrPct: 1.5 }]]),
  });
  assert.equal(established[0].eligible, true);

  const tooNew = scoreUniverse({
    ...base,
    candleStats: new Map([['NEWUSD', { days: 10, atrPct: 1.5 }]]),
  });
  assert.equal(tooNew[0].eligible, false);
  assert.ok(tooNew[0].reasons.some((reason) => reason.gate === 'history_days'));
});
