# TEST_RESULTS — Completion Sniper

Bounty: `u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8`
(Pump.fun 6H Paper Bot Sprint, harness `agent-fun/replay/v2`).
Package: `packages/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/`
(entrypoint `main.ts`, strategy `strategy.ts`, SDK shim `vendor/makefun-bot.ts`).

## Grade-local OFFICIAL (kit CLI, --driver process, 09 Des 2026)

Command (from inside the unpacked kit):

```sh
node cli/makefun.mjs grade-local --kit . --bot <package> --driver process
```

| Metric | Value |
| --- | --- |
| Net PnL | **+1.250983530 SOL** |
| Return | +12.51% (on 10 SOL capital) |
| 90% interval | 0.0199 – 2.6247 SOL |
| Fills | 111 |
| Coins traded | 38 |
| Round trips | 38 |
| Win rate | 0.2895 |
| Max drawdown | 0.0372 (3.7%) |
| Curve fees | 0.239521799 SOL |
| Tx fees | 0.011970000 SOL |
| Net PnL at 2x fees | +0.987104781 SOL |
| Rejected orders | 0 |
| Failed tx | 3 |

### Guardrails

- Qualifying round trips (filled buy ≥ 0.01 SOL, then a close): **38** — requirement 20, met.
- Max drawdown 3.7% — requirement ≤ 50%, met.
- Net PnL > 0 SOL — met (prize-eligible direction).

### Concentration

- Top 3 coins: **62%** of gains.
- Net PnL ex-top-3: **+0.14 SOL** — still positive without the best coins.

### Determinism

- 2 executions reproduced **byte for byte** (L1 regrade).
- `result_sha256`: `fda41c0627286f561d0d42dbdf8aec26a50197ceea8ad47b3e587452e6177e7b`
- `action_log_sha256`: `74159f7e61b3f7a5e2ea737a54f239c0ffccbd55ac6fb0bd530ae3d53111e464`

### Dataset

- Dev window `src-calib`: **128,058 events**.

## Stress (20 rebuilt copies)

Run 09 Des 2026 (~07:35 WIB), kit CLI `--stress 20`, same package and driver:

```sh
node cli/makefun.mjs grade-local --kit . --bot <package> --driver process --stress 20
```

| Metric | Value |
| --- | --- |
| Median net PnL | **−0.54 SOL** |
| p10 / p90 | −1.16 / +0.06 SOL |
| Copies losing money | **16 of 20** (only 4 positive) |
| Dev score rank | above 20 of 20 copies |

Per-copy net PnL (SOL): +0.06, −1.16, −0.37, −0.49, −1.22, −0.82, −0.21, +0.49, −0.66, −0.54, −0.02, −0.97, −0.58, −0.30, −0.70, −0.97, +0.43, +0.06, −0.54, −0.54.

Kit warnings: "the dev score is above 90% of the rebuilt copies of the dev window" and "half or more of the rebuilt copies lost money". The kit notes rebuilt copies show how much the dev score depends on the window's own coins; they are not a forecast of another window.

**Honest reading: the +1.251 SOL dev score is an outlier against its own rebuilt copies (median −0.54 SOL). The edge as measured depends heavily on the dev window's specific coins. The final 6h window is a different sample — expect a materially worse result than the dev number, and a negative final PnL is a live possibility.**

## Clean-copy verification

Run 09 Des 2026, ~07:24 WIB. Package copied to `/tmp/pumpfun-clean`
(`main.ts`, `strategy.ts`, `vendor/`, `README.md`, `LICENSE` — note: the copy
was taken before `TEST_RESULTS.md` itself was written into the package; that
file is documentation only and is not executed by the grader, so it cannot
affect the grade), then the same grade-local run from there:

```sh
node cli/makefun.mjs grade-local --kit . --bot /tmp/pumpfun-clean --driver process --json
```

| Metric | Official | Clean copy | Identical? |
| --- | --- | --- | --- |
| Net PnL | +1.250983530 SOL | +1.250983530 SOL | ✅ yes |
| Return | 0.125098353 | 0.125098353 | ✅ yes |
| Fills / coins / round trips | 111 / 38 / 38 | 111 / 38 / 38 | ✅ yes |
| Win rate | 0.289473684 | 0.289473684 | ✅ yes |
| Max drawdown | 0.037231707 | 0.037231707 | ✅ yes |
| Curve fees / tx fees | 0.239521799 / 0.011970000 SOL | 0.239521799 / 0.011970000 SOL | ✅ yes |
| Net PnL at 2x fees | +0.987104781 SOL | +0.987104781 SOL | ✅ yes |
| Rejected / failed tx | 0 / 3 | 0 / 3 | ✅ yes |
| 90% interval | 0.0199 – 2.6247 SOL | 19899996 – 2624742128 lamports | ✅ yes |
| Top-3 share / ex-top-3 | 62% / +0.14 SOL | 0.617540128 / +0.143696271 SOL | ✅ yes |
| `action_log_sha256` | `74159f7e…11e464` | `74159f7e61b3f7a5e2ea737a54f239c0ffccbd55ac6fb0bd530ae3d53111e464` | ✅ yes, byte-identical |
| L1 regrade | reproduced | `reproduced: true` | ✅ yes |
| `result_sha256` | `fda41c06…77e7b` | `ecdff19eafb4b8842273c9be36cb2ee8049819cfdec43b1cd7c5300a4d21ae96` | ❌ differs — expected: the kit's own mismatch note says `result_sha256` carries the grader's Node version (this machine node v24.22.1 vs the server's v26.13.1) and the worktree path/snapshot; it does not move the score. All scored metrics and the action log are identical. |
| Guardrails | compliant | `compliant: true` (38 counted round trips, drawdown ok) | ✅ yes |

**Verdict: PnL and determinism IDENTICAL from a clean copy.** The only
difference is `result_sha256`, which the kit itself attributes to the grader
Node version + worktree path, not to the entry.
