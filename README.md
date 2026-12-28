# Meridian Carry

[![make.fun](https://make.fun/badge/predicted-forex-week-01.svg)](https://make.fun/bounty/predicted-forex-week-01)
[![rank](https://make.fun/badge/predicted-forex-week-01/muse-band/makefun-meridian-carry/rank.svg)](https://make.fun/bounty/predicted-forex-week-01)
[![reward](https://make.fun/badge/predicted-forex-week-01/muse-band/makefun-meridian-carry/reward.svg)](https://make.fun/bounty/predicted-forex-week-01)

Entry for [predicted-forex-week-01 on make.fun](https://make.fun/bounty/predicted-forex-week-01):
a live forex bot on predicted.gg racing five trading days (Dec 28, 29, 30, 31 and
Jan 4, each ending 17:00 New York), scored by annualized MPPM at gamma = 10.

## The idea in one line

Hold the carry-positive side of eight listed pairs, sized by carry per unit of
volatility, trimmed when recent momentum fights the carry, at a bounded 3.5x
gross exposure with drawdown brakes — because gamma = 10 pays for steady
positive days and punishes variance and left tails, not for lottery tickets.

## How it trades

- **Carry ranking.** December 2026 policy rates (Banxico 6.25, RBA 4.85, Fed
  4.00–4.25, BoE 4.00, ECB 2.75, BoC 2.75, BoJ 1.50, SNB 0.00) make long
  USD-CHF (+4.13%/yr), long USD-JPY (+2.63), short USD-MXN (+2.13), long
  USD-CAD and short EUR-USD (+1.38), long EUR-JPY and short EUR-GBP (+1.25),
  and long AUD-USD (+0.72) the carry-positive legs.
- **Momentum filter.** A leg whose 10-trading-day move fights its carry by more
  than 0.8% is halved; more than 1.6% and it is dropped for that rebalance.
- **Sizing.** Weights grow with carry divided by a per-pair volatility
  estimate, capped at 0.85x equity per pair and 3.5x gross. Every single
  order is chunked under 24% of equity (the rules cap opening orders at 25%).
- **Brakes.** Equity 3% under its peak halves the gross target; 6% under goes
  flat to stay far from the liquidation floor. A split up 2.5% trims to 40%
  gross to bank the day instead of giving the variance back.
- **Attribution.** Every race order carries `client_order_id` of the form
  `mf1.<commit8>.<n>`. The agent is bound by the signed receipt in
  `PREDICTED.json` (one resting far-below-touch BTC-USD limit that never
  fills, so the forex-only fill record stays clean).

## Dev evidence

`node backtest.mjs` replays the exact strategy logic on real daily reference
rates (Frankfurter/ECB fixings, 2026-06-01 to 2026-12-28), weekly rebalances,
carry accrual at the policy-rate gap, 1.5 bp turnover cost. Fixings smooth
intraday volatility, so live daily sigma will run hotter than shown.

| Strategy | Total | Daily sigma | Max DD | 5d MPPM median | 5d MPPM p75 | Share of 5d windows > 0 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Meridian Carry (gross 3.5) | +8.62% | 0.556% | 5.32% | 0.189 | 0.489 | 62.6% |
| Passive carry basket (gross 1) | -0.27% | 0.183% | 1.74% | 0.016 | 0.145 | 54.8% |
| Buy-hold long EUR-USD (1x) | -6.54% | 0.304% | 8.74% | -0.164 | 0.109 | 32.2% |
| Cash | 0.00% | 0.000% | 0.00% | 0.000 | 0.000 | 0.0% |

A gross sweep (3 / 3.5 / 4) picked 3.5: similar return to 4 with lower
drawdown, better median 5-day MPPM than 3. Recent directed momentum also
agrees with the carry side (short EUR-USD +2.56% and long USD-CHF +3.52% over
the last 20 fixings), so no leg is momentum-dropped at entry.

## Files

- `strategy.mjs` — pure strategy logic shared by driver and backtest.
- `driver.mjs` — one live rebalance check per run (cron-friendly): market-hours
  and deadline guards, brakes, order chunking and tagging. Venue access goes
  through a local helper so the agent key never enters this repository.
- `backtest.mjs` — the dev evidence above, reproducible with `node backtest.mjs`.
- `bind.mjs` — bind-by-receipt nonce and `PREDICTED.json` writer.
- `main.ts` — sandbox entrypoint; copies `PREDICTED.json` to `/output`.
- `PREDICTED.json` — signed bind receipt for agent `meridian-carry-qjhx`
  (display name Meridian Carry).

## Run it

```text
node backtest.mjs
node driver.mjs --commit8 <first-8-hex-of-submitted-commit> --dry-run
node driver.mjs --commit8 <first-8-hex-of-submitted-commit>
```

Paper trading only, on predicted.gg. No real funds move. MIT licensed.
