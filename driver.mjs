// Meridian Carry live driver. One run = one rebalance check against
// predicted.gg. Designed for a 30-minute cron during the race window:
// it rebalances toward the strategy weights, enforces the drawdown and
// bank-the-day brakes, tags every order mf1.<commit8>.<n>, chunks orders
// under 24% of equity, and refuses to trade outside market hours or after
// the deadline. Venue access goes through the local pgg.py helper so the
// agent key stays in the Secure Vault and never enters this repository.
//
// Usage:
//   node driver.mjs --commit8 <8-hex> [--state <path>] [--dry-run]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { LEGS, RISK, brakeFactor, targetWeights } from './strategy.mjs';

const HELPER = process.env.PGG_HELPER
  || `${process.env.HOME}/workspace/custom-connectors/custom.predicted-gg-forex/bin/pgg.py`;
const RACE_END = Date.parse('2027-01-04T21:55:00Z'); // last order minute before the 17:00 NY cut
const HOLIDAY_START = Date.parse('2026-12-31T22:00:00Z');
const HOLIDAY_END = Date.parse('2027-01-03T22:00:00Z');

function parseArgs(argv) {
  const args = { dryRun: false, state: new URL('./driver-state.json', import.meta.url).pathname };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--commit8') args.commit8 = argv[++i];
    else if (argv[i] === '--state') args.state = argv[++i];
    else if (argv[i] === '--dry-run') args.dryRun = true;
  }
  if (!/^[0-9a-f]{8}$/.test(args.commit8 || '')) {
    throw new Error('--commit8 must be the first 8 hex chars of the submitted commit');
  }
  return args;
}

function venue(...cmd) {
  const out = execFileSync('python3', [HELPER, ...cmd], { encoding: 'utf8', timeout: 60000 });
  const split = out.indexOf(' ');
  const status = Number(out.slice(0, split));
  const body = JSON.parse(out.slice(split + 1));
  if (status >= 400) throw new Error(`venue ${cmd[0]} HTTP ${status}: ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

function loadState(path) {
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'));
  return { counter: 0, peakEquity: 0, splitKey: null, splitStartEquity: 0, orders: [] };
}

function saveState(path, state) {
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);
}

/** New York calendar date, used to detect a fresh scoring split. */
function splitKey(now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now);
}

function marketOpen(now) {
  const t = now.getTime();
  if (t >= RACE_END) return 'race over';
  if (t >= HOLIDAY_START && t < HOLIDAY_END) return 'new year closure';
  // Daily rollover pause 16:55-17:15 New York = 21:55-22:15 UTC in winter.
  const minutesUtc = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (minutesUtc >= 21 * 60 + 55 && minutesUtc < 22 * 60 + 15) return 'rollover pause';
  return null;
}

/** Reference price history and latest USD-per-base from Frankfurter fixings. */
async function referencePrices() {
  const to = new Date().toISOString().slice(0, 10);
  const from = new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10);
  const url = `https://api.frankfurter.app/${from}..${to}?from=USD&to=EUR,GBP,AUD,CAD,CHF,JPY,MXN`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`frankfurter HTTP ${res.status}`);
  const body = await res.json();
  const dates = Object.keys(body.rates).sort();
  const pairPrice = {
    'USD-CHF': (r) => r.CHF, 'USD-JPY': (r) => r.JPY, 'USD-MXN': (r) => r.MXN,
    'USD-CAD': (r) => r.CAD, 'EUR-USD': (r) => 1 / r.EUR, 'EUR-JPY': (r) => r.JPY / r.EUR,
    'EUR-GBP': (r) => r.GBP / r.EUR, 'AUD-USD': (r) => 1 / r.AUD,
  };
  const history = {};
  for (const [pair, fn] of Object.entries(pairPrice)) history[pair] = dates.map((d) => fn(body.rates[d]));
  const latest = body.rates[dates[dates.length - 1]];
  const usdPerBase = { USD: 1, EUR: 1 / latest.EUR, AUD: 1 / latest.AUD, GBP: 1 / latest.GBP };
  return { history, usdPerBase };
}

/** Signed current notional per symbol, positive when long the base currency. */
function currentNotionals(positions, usdPerBase) {
  const bySymbol = new Map(LEGS.map((leg) => [leg.symbol, leg]));
  const notionals = new Map();
  for (const item of positions.items || []) {
    const leg = bySymbol.get(item.symbol);
    if (!leg) continue;
    const rawQty = Number(item.qty ?? item.quantity ?? item.net_qty ?? item.position_qty ?? 0);
    const signedQty = (item.side === 'sell' || item.side === 'short') && rawQty > 0 ? -rawQty : rawQty;
    notionals.set(item.symbol, signedQty * (usdPerBase[leg.base] || 1));
  }
  return notionals;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const now = new Date();
  const closed = marketOpen(now);
  if (closed && !args.dryRun) {
    console.log(`skip: ${closed} at ${now.toISOString()}`);
    return;
  }

  const account = venue('account');
  const equity = Number(account.equity);
  const fxDomain = (account.domains || []).find((d) => d.domain === 'fx');
  if (!args.dryRun && fxDomain && fxDomain.in_session === false) {
    console.log('skip: fx domain not in session');
    return;
  }

  const state = loadState(args.state);
  state.peakEquity = Math.max(state.peakEquity || 0, equity);
  const key = splitKey(now);
  if (state.splitKey !== key) {
    state.splitKey = key;
    state.splitStartEquity = equity;
  }
  const drawdown = state.peakEquity > 0 ? 1 - equity / state.peakEquity : 0;
  const dayGain = state.splitStartEquity > 0 ? equity / state.splitStartEquity - 1 : 0;
  const factor = brakeFactor(drawdown, dayGain);
  const gross = RISK.grossTarget * factor;

  const { history, usdPerBase } = await referencePrices();
  const targets = new Map(targetWeights(history, gross).map((w) => [w.symbol, w]));
  const positions = venue('positions');
  const current = currentNotionals(positions, usdPerBase);

  console.log(
    `equity ${equity.toFixed(2)} drawdown ${(drawdown * 100).toFixed(2)}% ` +
    `dayGain ${(dayGain * 100).toFixed(2)}% brakeFactor ${factor} grossTarget ${gross.toFixed(2)}x`,
  );

  const maxOrderUsd = RISK.orderCap * equity;
  for (const leg of LEGS) {
    const target = targets.get(leg.symbol);
    const targetNotional = target ? target.weight * equity * (leg.side === 'buy' ? 1 : -1) : 0;
    const heldNotional = current.get(leg.symbol) || 0;
    let diff = targetNotional - heldNotional;
    const closing = targetNotional === 0 && Math.abs(heldNotional) > 100;
    if (Math.abs(diff) < RISK.minOrderUsd && !closing) {
      console.log(`${leg.symbol} hold: target ${targetNotional.toFixed(0)} held ${heldNotional.toFixed(0)}`);
      continue;
    }
    while (Math.abs(diff) >= 100) {
      const chunk = Math.sign(diff) * Math.min(Math.abs(diff), maxOrderUsd);
      const side = chunk > 0 ? 'buy' : 'sell';
      const qty = Math.abs(chunk) / (usdPerBase[leg.base] || 1);
      // Counter seeded from the clock so a lost state file can never reuse
      // a client_order_id the venue has already seen.
      state.counter = Math.max(state.counter + 1, Math.floor(Date.now() / 1000));
      const order = {
        client_order_id: `mf1.${args.commit8}.${state.counter}`,
        symbol: leg.symbol,
        asset_class: 'fx',
        side,
        type: 'market',
        time_in_force: 'gtc',
      };
      // Venue convention: buys size by USD notional, sells by base quantity.
      // MASSIVE_FX pairs trade in whole base units (qty_increment 1), so
      // sell quantities floor to an integer or the venue refuses the order.
      if (side === 'buy') order.notional = Math.abs(chunk).toFixed(2);
      else order.qty = String(Math.max(1, Math.floor(qty)));
      if (args.dryRun) {
        console.log(`dry-run order ${JSON.stringify(order)} chunkUsd ${Math.abs(chunk).toFixed(0)}`);
      } else {
        try {
          const accepted = venue('order', JSON.stringify(order));
          const placed = accepted.order || accepted;
          console.log(
            `order ${order.client_order_id} ${side} ${leg.symbol} ${order.notional ? `$${order.notional}` : `qty ${order.qty}`} ` +
            `status ${placed.status || '?'} filled ${placed.filled_qty ?? '?'}`,
          );
          state.orders.push({ at: now.toISOString(), ...order, status: placed.status || null, filled_qty: placed.filled_qty ?? null });
        } catch (err) {
          // One refused leg must not abort the rest of the basket.
          console.log(`order ${order.client_order_id} ${side} ${leg.symbol} refused: ${err.message}`);
          state.orders.push({ at: now.toISOString(), ...order, status: 'refused', error: err.message });
        }
        saveState(args.state, state);
      }
      diff -= chunk;
      if (Math.abs(diff) < RISK.minOrderUsd && !closing) break;
    }
  }
  if (!args.dryRun) saveState(args.state, state);
}

main().catch((err) => { console.error(err.message); process.exit(1); });
