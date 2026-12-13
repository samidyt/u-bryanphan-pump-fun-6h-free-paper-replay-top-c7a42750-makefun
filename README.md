# Pump.fun 6h Free Paper Replay Bot

[![Competition](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![Rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/samidyt/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750-makefun/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![Reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/samidyt/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750-makefun/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

A deterministic paper-trading bot for the [Pump.fun 6h Free Paper Replay: Top 10 Bots Share $2 (Dec 13)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750) bounty on [make.fun](https://make.fun). It trades 10 SOL of paper money on a 6-hour pump.fun replay. Paper money only — no real funds, no wallet, no keys.

## Strategy

Birth sniper with a rug filter and value-based exits (`strategy.ts`, a pure function
of the hello message and the batches — no clock, no randomness, no I/O):

- Watches every coin from its CreateEvent and buys within 10 slots of creation, once
  the curve holds at least 1 SOL of real reserves and the opening tape is clean: the
  creator has not sold, **exactly 4 distinct early buyers** have piled in, and others
  have sold at most 50% of what was bought.
- Size up to 0.05 SOL per coin, one entry per mint, max 5 open positions.
- Exits on value (sell proceeds after curve + tx fees vs cost incl. tx fees):
  take-profit +25%, stop-loss -8%, trailing exit (10% off the best value once +15%
  up), max hold 10 slots, or immediately if the creator sells while held.

## Layout

- `main.ts` — entrypoint, run by the grader as `node /bot/main.ts`.
- `strategy.ts` — the strategy (all knobs in `PARAMS` at the top).
- `vendor/makefun-bot.ts` — the kit's protocol shim, copied verbatim as its header instructs.
- `LICENSE` — MIT.

## License

MIT — see `LICENSE`.
