// Meridian Carry: carry-ranked, momentum-filtered forex basket for predicted.gg.
// Pure functions only. The driver and the backtest share this exact logic.
//
// Scoring reality (make.fun predicted-forex-week-01): annualized MPPM at
// gamma = 10 over five daily splits. That metric pays for steady positive
// days and punishes variance roughly like mean - 4.5 * sigma^2 per day, so
// this strategy targets a bounded gross exposure, diversifies across eight
// pairs, banks part of a strong day, and cuts size hard on drawdown instead
// of chasing a lottery ticket. A liquidation scores the -100 floor, so the
// brakes below are part of the strategy, not decoration.

// Policy rates read 2026-12-28 (December 2026 decisions): Fed 4.00-4.25,
// ECB deposit 2.75, BoE 4.00, BoJ 1.50, SNB 0.00, BoC 2.75, RBA 4.85,
// Banxico 6.25. Carry is the annual rate gap earned in the leg direction.
export const POLICY_RATES = {
  USD: 4.125, EUR: 2.75, GBP: 4.0, JPY: 1.5,
  CHF: 0.0, CAD: 2.75, AUD: 4.85, MXN: 6.25,
};

// One leg per listed pair. `side` is the carry-positive direction:
// long the higher-rate currency, short the lower-rate one. `vol` is a rough
// daily volatility estimate (percent) used only to scale weights down on the
// jumpier pairs. `usdPerBase` converts a base-currency quantity to dollars
// at order time from the reference price (see driver).
export const LEGS = [
  { pair: 'USD-CHF', symbol: 'USD-CHF.MASSIVE_FX', side: 'buy',  base: 'USD', quote: 'CHF', vol: 0.45 },
  { pair: 'USD-JPY', symbol: 'USD-JPY.MASSIVE_FX', side: 'buy',  base: 'USD', quote: 'JPY', vol: 0.55 },
  { pair: 'USD-MXN', symbol: 'USD-MXN.MASSIVE_FX', side: 'sell', base: 'USD', quote: 'MXN', vol: 0.70 },
  { pair: 'USD-CAD', symbol: 'USD-CAD.MASSIVE_FX', side: 'buy',  base: 'USD', quote: 'CAD', vol: 0.40 },
  { pair: 'EUR-USD', symbol: 'EUR-USD.MASSIVE_FX', side: 'sell', base: 'EUR', quote: 'USD', vol: 0.45 },
  { pair: 'EUR-JPY', symbol: 'EUR-JPY.MASSIVE_FX', side: 'buy',  base: 'EUR', quote: 'JPY', vol: 0.55 },
  { pair: 'EUR-GBP', symbol: 'EUR-GBP.MASSIVE_FX', side: 'sell', base: 'EUR', quote: 'GBP', vol: 0.30 },
  { pair: 'AUD-USD', symbol: 'AUD-USD.MASSIVE_FX', side: 'buy',  base: 'AUD', quote: 'USD', vol: 0.50 },
];

export const RISK = {
  grossTarget: 3.5,        // total notional / equity; backtest gross sweep 3/3.5/4 picked 3.5
  legCap: 0.85,            // max notional / equity in one pair
  orderCap: 0.24,          // max notional / equity per single order (rules: 0.25)
  momentumDropPct: -1.6,   // drop a leg whose 10-day move fights carry by more than this
  momentumTrimPct: -0.8,   // halve a leg whose 10-day move fights carry by more than this
  brakeHalfDrawdown: 0.03, // equity 3% under peak: halve gross target
  brakeFlatDrawdown: 0.06, // equity 6% under peak: go flat, protect the score floor
  bankDayGain: 0.025,      // up 2.5% on the split: trim to 40% gross and bank the day
  bankGrossFactor: 0.4,
  minOrderUsd: 1500,       // ignore dust rebalances below this notional
};

/** Annual carry (percent) earned holding this leg in its carry direction. */
export function carryPct(leg) {
  const longRate = leg.side === 'buy' ? POLICY_RATES[leg.base] : POLICY_RATES[leg.quote];
  const shortRate = leg.side === 'buy' ? POLICY_RATES[leg.quote] : POLICY_RATES[leg.base];
  return longRate - shortRate;
}

/**
 * Ten-trading-day momentum of a leg in its carry direction, in percent.
 * `series` is the pair price history oldest-first (quote per base).
 */
export function momentumPct(leg, series, lookback = 10) {
  if (!series || series.length <= lookback) return 0;
  const now = series[series.length - 1];
  const then = series[series.length - 1 - lookback];
  if (!(now > 0) || !(then > 0)) return 0;
  const pairMove = (now / then - 1) * 100;
  return leg.side === 'buy' ? pairMove : -pairMove;
}

/**
 * Target weights (notional / equity, always positive; direction is leg.side).
 * Weight grows with carry per unit of volatility, is trimmed or dropped when
 * recent momentum fights the carry, then scaled to the gross target with a
 * per-leg cap. `prices` maps pair -> price history oldest-first.
 */
export function targetWeights(prices, grossTarget = RISK.grossTarget) {
  const scored = LEGS.map((leg) => {
    const mom = momentumPct(leg, prices?.[leg.pair]);
    let factor = 1;
    if (mom <= RISK.momentumDropPct) factor = 0;
    else if (mom <= RISK.momentumTrimPct) factor = 0.5;
    return { leg, mom, raw: (carryPct(leg) / leg.vol) * factor };
  }).filter((s) => s.raw > 0);

  const totalRaw = scored.reduce((sum, s) => sum + s.raw, 0);
  if (totalRaw <= 0) return [];

  // Scale to gross, cap legs, then hand the capped excess to uncapped legs
  // once. One redistribution pass is enough at eight legs.
  let weights = scored.map((s) => ({ ...s, weight: (s.raw / totalRaw) * grossTarget }));
  for (let pass = 0; pass < 3; pass += 1) {
    const excess = weights.reduce((sum, w) => sum + Math.max(0, w.weight - RISK.legCap), 0);
    if (excess <= 1e-9) break;
    const room = weights.filter((w) => w.weight < RISK.legCap);
    const roomRaw = room.reduce((sum, w) => sum + w.raw, 0);
    weights = weights.map((w) => {
      if (w.weight >= RISK.legCap) return { ...w, weight: RISK.legCap };
      const add = roomRaw > 0 ? excess * (w.raw / roomRaw) : 0;
      return { ...w, weight: Math.min(RISK.legCap, w.weight + add) };
    });
  }
  return weights
    .filter((w) => w.weight > 0.01)
    .map((w) => ({
      pair: w.leg.pair,
      symbol: w.leg.symbol,
      side: w.leg.side,
      weight: w.weight,
      carryPct: carryPct(w.leg),
      momentumPct: w.mom,
    }));
}

/**
 * Gross exposure factor from the risk brakes. `drawdown` is peak-to-now
 * equity loss as a fraction, `dayGain` is this split's gain as a fraction.
 */
export function brakeFactor(drawdown, dayGain) {
  if (drawdown >= RISK.brakeFlatDrawdown) return 0;
  let factor = 1;
  if (drawdown >= RISK.brakeHalfDrawdown) factor = Math.min(factor, 0.5);
  if (dayGain >= RISK.bankDayGain) factor = Math.min(factor, RISK.bankGrossFactor);
  return factor;
}

/** Annualized MPPM at gamma = 10 from daily split returns (fractions). */
export function mppmGamma10(dailyReturns) {
  if (!dailyReturns.length) return 0;
  const gamma = 10;
  const meanG = dailyReturns.reduce((sum, r) => sum + Math.pow(1 + r, 1 - gamma), 0) / dailyReturns.length;
  return (260 / (1 - gamma)) * Math.log(meanG);
}
