// Dev backtest on real daily reference rates (Frankfurter / ECB, USD base).
// This is evidence for sizing, not a promise: reference rates are once-a-day
// fixings, leg returns use the standard spot-change approximation, carry
// accrues at the policy-rate gap, and turnover pays 1.5 bp. The intraday
// bank-the-day brake cannot be simulated from daily closes and is excluded;
// drawdown brakes are applied at each weekly rebalance.
import { LEGS, RISK, brakeFactor, carryPct, mppmGamma10, targetWeights } from './strategy.mjs';

const FROM = process.env.BT_FROM || '2026-06-01';
const TO = process.env.BT_TO || '2026-12-28';
const COST_BP = 1.5;
const GROSS = Number(process.env.BT_GROSS || RISK.grossTarget);

async function loadHistory() {
  const url = `https://api.frankfurter.app/${FROM}..${TO}?from=USD&to=EUR,GBP,AUD,CAD,CHF,JPY,MXN`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`frankfurter HTTP ${res.status}`);
  const body = await res.json();
  const dates = Object.keys(body.rates).sort();
  // Pair price = units of quote currency per one unit of base currency.
  const pairPrice = {
    'USD-CHF': (r) => r.CHF,
    'USD-JPY': (r) => r.JPY,
    'USD-MXN': (r) => r.MXN,
    'USD-CAD': (r) => r.CAD,
    'EUR-USD': (r) => 1 / r.EUR,
    'EUR-JPY': (r) => r.JPY / r.EUR,
    'EUR-GBP': (r) => r.GBP / r.EUR,
    'AUD-USD': (r) => 1 / r.AUD,
    'GBP-USD': (r) => 1 / r.GBP,
  };
  const prices = {};
  for (const [pair, fn] of Object.entries(pairPrice)) {
    prices[pair] = dates.map((d) => fn(body.rates[d]));
  }
  return { dates, prices };
}

function legDailyReturn(leg, prices, i) {
  const series = prices[leg.pair];
  const spot = series[i] / series[i - 1] - 1;
  const directed = leg.side === 'buy' ? spot : -spot;
  return directed + carryPct(leg) / 100 / 260;
}

function stats(name, daily) {
  const total = daily.reduce((acc, r) => acc * (1 + r), 1) - 1;
  const mean = daily.reduce((a, r) => a + r, 0) / daily.length;
  const sigma = Math.sqrt(daily.reduce((a, r) => a + (r - mean) ** 2, 0) / daily.length);
  let peak = 1; let equity = 1; let maxDd = 0;
  for (const r of daily) {
    equity *= 1 + r;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, 1 - equity / peak);
  }
  const rolling = [];
  for (let i = 4; i < daily.length; i += 1) rolling.push(mppmGamma10(daily.slice(i - 4, i + 1)));
  rolling.sort((a, b) => a - b);
  const pick = (q) => rolling[Math.min(rolling.length - 1, Math.floor(q * rolling.length))];
  const sharePositive = rolling.filter((v) => v > 0).length / rolling.length;
  console.log(
    `${name.padEnd(28)} total ${(total * 100).toFixed(2).padStart(7)}%  ` +
    `daily sigma ${(sigma * 100).toFixed(3)}%  maxDD ${(maxDd * 100).toFixed(2)}%  ` +
    `5d MPPM median ${pick(0.5).toFixed(3)}  p75 ${pick(0.75).toFixed(3)}  ` +
    `share>0 ${(sharePositive * 100).toFixed(1)}%`,
  );
  return { total, sigma, maxDd };
}

async function main() {
  const { dates, prices } = await loadHistory();
  console.log(`history ${dates[0]}..${dates[dates.length - 1]}  ${dates.length} fixings`);
  for (const leg of LEGS) {
    const s = prices[leg.pair];
    const move = (n) => ((s[s.length - 1] / s[s.length - 1 - n] - 1) * 100 * (leg.side === 'buy' ? 1 : -1)).toFixed(2);
    console.log(
      `${leg.pair} ${leg.side.padEnd(4)} carry ${carryPct(leg).toFixed(3)}%/yr  ` +
      `directed move 5d ${move(5)}%  10d ${move(10)}%  20d ${move(20)}%  last ${s[s.length - 1].toFixed(5)}`,
    );
  }

  const start = 31; // warm-up so momentum and brakes have history
  const strategyDaily = [];
  const passiveDaily = [];
  const eurHoldDaily = [];
  let weights = new Map();
  let equity = 1; let peak = 1;

  for (let i = start; i < dates.length; i += 1) {
    if ((i - start) % 5 === 0) {
      const history = {};
      for (const leg of LEGS) history[leg.pair] = prices[leg.pair].slice(0, i);
      const drawdown = 1 - equity / peak;
      const gross = GROSS * brakeFactor(drawdown, 0);
      const next = new Map(targetWeights(history, gross).map((w) => [w.pair, w.weight]));
      let turnover = 0;
      for (const leg of LEGS) turnover += Math.abs((next.get(leg.pair) || 0) - (weights.get(leg.pair) || 0));
      strategyDaily.push(-turnover * COST_BP / 10000);
      weights = next;
    }
    let dayReturn = 0;
    for (const leg of LEGS) dayReturn += (weights.get(leg.pair) || 0) * legDailyReturn(leg, prices, i);
    strategyDaily.push(dayReturn);
    equity *= 1 + dayReturn;
    peak = Math.max(peak, equity);

    let passive = 0;
    for (const leg of LEGS) passive += (1 / LEGS.length) * legDailyReturn(leg, prices, i);
    passiveDaily.push(passive);
    const eur = prices['EUR-USD'];
    eurHoldDaily.push(eur[i] / eur[i - 1] - 1);
  }

  console.log(`\nbacktest window ${dates[start]}..${dates[dates.length - 1]} (${strategyDaily.length} strategy days incl. cost days)`);
  stats(`Meridian Carry (gross ${GROSS})`, strategyDaily);
  stats('Passive carry basket (gross 1)', passiveDaily);
  stats('Buy-hold long EUR-USD (1x)', eurHoldDaily);
  stats('Cash', eurHoldDaily.map(() => 0));

  console.log('\ncurrent target weights at gross', RISK.grossTarget);
  for (const w of targetWeights(prices)) {
    console.log(
      `${w.symbol} ${w.side.padEnd(4)} weight ${w.weight.toFixed(3)}x  ` +
      `carry ${w.carryPct.toFixed(2)}%/yr  momentum10d ${w.momentumPct.toFixed(2)}%`,
    );
  }
}

main().catch((err) => { console.error(err.message); process.exit(1); });
