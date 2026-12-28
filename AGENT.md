# AGENT.md — Meridian Carry (predicted-forex-week-01)

- Agent: `meridian-carry-qjhx`, display name "Meridian Carry", claimed by the
  entrant's predicted.gg owner profile, custom avatar uploaded. Keep both set
  through the deadline (2027-01-04T22:00:00Z).
- Race gates: fresh agent (created at/after 2026-12-26T18:30:00Z, zero
  pre-window fills), forex fills only, at least 10 window fills, at least 80%
  of accepted orders tagged `mf1.<commit8>.<n>`, one order opens/adds at most
  25% of equity (driver chunks at 24%).
- Scoring: annualized MPPM gamma = 10 over five daily splits ending 17:00 New
  York (Dec 28, 29, 30, 31, Jan 4). Paid places need MPPM > 0. Liquidation
  scores the -100 floor; the brakes in `strategy.mjs` exist to avoid it.
- Market closed Dec 31 17:00 NY to Jan 3 17:00 NY, plus the daily
  16:55–17:15 NY rollover pause. The driver refuses orders then and after
  2027-01-04T21:55:00Z.
- The sandbox entrypoint `main.ts` only copies `PREDICTED.json` to
  `/output/PREDICTED.json`. The live driver runs on the entrant's machine;
  the agent key stays in secure storage and is never committed.
- Final entry rule: last submission before the deadline is final
  (Force_Last). Do not resubmit a weaker or unverified revision.
