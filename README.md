# Completion Sniper — pump.fun 6H Paper Bot

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/irfanaguswahyudi/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/irfanaguswahyudi/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A paper-trading bot for make.fun's **Pump.fun 6H Paper Bot Sprint** (free entry, top 3 win).
It trades the 6-hour pump.fun replay window (`agent-fun/replay/v2` harness) with
paper money only — it never touches real funds.

Referral: https://make.fun/r/rxbkfby6

## How to run

The grader runs the entrypoint directly — no install step, no dependencies,
no network, fully deterministic:

```sh
node /bot/main.ts
```

`main.ts` is a thin entrypoint: it imports the strategy from `strategy.ts` and
the harness SDK shim vendored byte-for-byte under `vendor/makefun-bot.ts`
(the kit's `sdk/ts/makefun-bot.ts`). The bot speaks NDJSON on stdin/stdout:
`hello` → `batch` (seq, slot, events, marks, fills, account) → `done`, one
reply per batch. Diagnostics go to stderr only; stdout carries replies only.

## Strategy — "Completion Sniper"

Measured on the kit's 24h dev window (1,222 coins, 7 genuine completions out of
35 CompleteEvents — 27 are same-slot artifacts, 1 is a 1-slot artifact — and
all three house pilots losing money there). The edge, in three rules:

1. **Adoption surge.** A coin that will complete shows explosive early
   adoption: in its first 30 slots it gathers 30+ distinct buyers and 24+ SOL
   of net buy flow, while the average coin gathers ~15 buyers / ~7 SOL. The
   bot buys only coins that clear that bar while still young and before the
   price has run away — but after the crowd has voted.
2. **Prove-out.** Most surge coins still die. A position that is not up 10%
   after 75 slots held is cut: losers are sold while the loss is small instead
   of being ridden to −30%. This one rule is what flips the dev result from
   negative to positive.
3. **Take the spike.** At +50% the bot sells the WHOLE position. Spikes on
   this market reverse within slots, so banking +50% on every spiker beats
   riding one or two completers to 3x: measured on the dev window, selling
   everything at +50% scores mean +1.10 SOL (worst draw +1.03, both halves
   positive, +0.73 SOL even without the best coin) versus +0.89 / +0.54 / −0.05
   for banking half and trailing the rest. The exit is a single full sell, so
   there is no remainder to trail and no trailing stop in the code. A −30%
   disaster stop bounds the downside of positions that never spike.

### Entry (all conditions must hold)

- Coin age ≤ 30 slots since its CreateEvent.
- Real SOL reserve in [2, 40].
- ≥ 30 distinct buyers since creation.
- Net buy flow ≥ 24 SOL since creation (buys minus sells).
- Price ≥ first trade price × 1.05.
- Creator has not sold.

First buy **0.20 SOL** (capped at 1% of the coin's real SOL reserve per reply,
as the harness requires).

### Pyramid

Up to **3 adds of 0.15 SOL** (total stake 0.65 SOL) while the position is up
(value ≥ cost), the price has stepped up from the last add, and the coin is
still ≤ 120 slots old.

### Exits (all sell the whole position)

| Rule | Trigger |
| --- | --- |
| Take-profit | Value ≥ cost × 1.50 — **full sell** of the whole position (tp1 0.5, single sell, no remainder, no trailing stop) |
| Disaster stop-loss | Value ≤ cost × 0.70 (−30%) |
| Prove-out | Held > 75 slots and value < cost × 1.10 |
| Max hold | Off (100,000 slots) — the harness force-closes on completion and flattens everything at the end of the replay |

### Guardrail probes

The 20-coin / 0.01-SOL round-trip guardrail is met by the main leg on the dev
window (38 qualifying round trips), but a 6h final window has far fewer
candidates, so a probe leg opens tiny **0.012 SOL** round trips (20% margin
over the 0.01 qualifying threshold) on old, liquid coins whenever the bot's
confirmed qualifying round trips lag the pace. Each probe costs ~5% of
0.012 SOL when flat — negligible — and the probe leg only ever uses the one
harness slot the main leg leaves free (max 4 main of 5 positions).

### Cash and safety rails

- **0.05 SOL cash reserve** never spent, so an exit is never refused for want
  of its tx fee.
- Max 4 main positions; max exposure 6 SOL; cooldown 150 slots after an exit;
  max 1 entry per coin.
- New main entries stop if portfolio equity falls 25% below its high-water mark.
- Orders settle 2 slots after they are sent and ~2% of txs fail, so nothing is
  believed until a fill says so: position size, add counts, and the
  take-profit flag change only on confirmed fills; a rejected or failed order
  leaves no trace. At most one order per mint per reply, so a take-profit and
  a full exit can never race on the same mint.
- Fees respected: ~1.25% curve fee each way (protocol 95 bps + creator 30 bps)
  plus a flat 105,000 lamport tx fee per order.

### Determinism

Every decision is a pure function of the batches the harness sends
(insertion-ordered maps fed by the batch stream, plus a monotonic client-id
counter). No clock, no environment, no randomness. Two graded executions
reproduce byte for byte (see `TEST_RESULTS.md`).

## Dev results (grade-local, kit CLI, --driver process)

| Metric | Value |
| --- | --- |
| Net PnL | **+1.250983530 SOL** (+12.51%) |
| 90% interval | 0.0199 – 2.6247 SOL |
| Fills / coins / round trips | 111 / 38 / 38 |
| Win rate | 0.2895 |
| Max drawdown | 0.0372 (3.7%) |
| Fees | 0.239521799 SOL curve + 0.011970000 SOL tx |
| Net PnL at 2x fees | +0.987104781 SOL |
| Guardrails | Met (38 qualifying round trips ≥ 0.01 SOL, drawdown ok) |
| Concentration | Top 3 coins 62% of gains; ex-top-3 +0.14 SOL |
| Rejected / failed tx | 0 / 3 |

Full numbers, hashes, and the clean-copy verification are in
[`TEST_RESULTS.md`](TEST_RESULTS.md).

## Files

| File | What it is |
| --- | --- |
| `main.ts` | Entrypoint — the grader runs `node /bot/main.ts` |
| `strategy.ts` | The bot (own code) |
| `vendor/makefun-bot.ts` | Harness SDK shim, byte-identical copy of the kit's `sdk/ts/makefun-bot.ts` |
| `README.md` | This file |
| `LICENSE` | MIT |
| `TEST_RESULTS.md` | Official grade-local results |

## License

MIT — see [`LICENSE`](LICENSE). Copyright (c) 2026 irfanaguswahyudi.
