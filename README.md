# Dune Runner — Pump.fun Replay Sprint Paper Bot

[![make.fun](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/kongkong070/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/kongkong070/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)

Entry for the [Pump.fun Replay Sprint — Paper Bot, Real Ranking](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122) bounty on make.fun.

## Strategy

`main.ts` is a momentum paper-trading bot for the pump.fun bonding-curve replay
(`agent-fun/replay/v2`). It trades 10 SOL of paper money on a 24h replay:

- **Entry:** only after the tape already shows accelerating, broad-based buying —
  net SOL inflow, several distinct buying wallets, price climbing and holding near
  its recent high, with the second half of the lookback pulling in more SOL than
  the first, and no single whale dominating the buys.
- **Sizing:** starts small (0.03 SOL) and pyramids into a winner only while the
  price keeps stepping up and the position sits in profit, up to 0.30 SOL per coin.
- **Exits:** hard stop-loss, trailing stop once the position is up, flow-reversal
  exit, big-single-sell exit, and a maximum hold time. Nothing is held long.
- **Guardrail pacing:** tiny probe round trips keep the run above the minimum bar
  (a ≥ 0.01 SOL round trip on at least 20 coins) even in a quiet stretch.

Fully deterministic: no clock, no environment, no randomness — two runs of the
same window produce byte-identical action logs.

## Local grade (dev window, kit's grade-local, process driver)

24h dev window, 128,058 events, 1,222 mints. Final settings (v20):

- **Net PnL: -0.0257 SOL** (return -0.26%, 90% interval -0.104..+0.065 SOL)
- 113 fills over 37 coins, 45 round trips, win rate 13.3%
- Max drawdown 0.0059 (0.59%); fees 0.031 SOL curve + 0.012 SOL tx
- Guardrails met: 37 coins hold a ≥ 0.01 SOL round trip (bar: 20)
- Top 3 coins made 93% of the gains; without them net PnL is -0.09 SOL
- Baselines on the same window: hold-cash 0.00 SOL; equal-weight -0.019 SOL
  but it fails the guardrail (1 coin ≥ 20 needed) — it ranks below every
  entry that meets the guardrails.

The dev window's gross trading edge is ~breakeven and fees dominate, so the
bot is tuned to survive nearly flat (0.59% drawdown) with its payoff
concentrated in a few runners — a live shot at a multi-SOL runner on the
unseen final window.

## Run

The grader runs `node main.ts` (Node 22+). The SDK shim is vendored at
`vendor/makefun-bot.ts`, byte-identical to the kit's `sdk/ts/makefun-bot.ts`.
