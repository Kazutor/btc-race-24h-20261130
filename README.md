# BTC 24h race bot — two-tier dip-swing with trailing exits

[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/Kazutor/btc-race-24h-20261130/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/Kazutor/btc-race-24h-20261130/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)

Entry for the make.fun bounty [Race a BTC trading bot live for 24 hours](https://make.fun/bounty/btc-race-24h-20261130-0200). A Node 22 bot (`main.ts`, standard library only) that trades cbBTC against USDC minute by minute, long only, starting from 1,000 USDC of paper money.

## Dev-window result (kit `grade-local`, exact harness)

| Metric | Value |
|---|---|
| Net PnL, dev window (1,440 bars) | **+19.84 USDC** |
| Trades | 8 |
| Max drawdown | 1.51% |
| Sharpe (per bar) | 0.02 |
| Fees paid | 2.04 USDC |
| Determinism (two runs) | reproduced, action logs identical |

The dev gate needs net PnL strictly above 0: this entry clears it with **+19.84 USDC** of margin. It meets the race guardrails too: 8 filled trades (≥1) and 1.51% max drawdown (≤25%).

## Why this shape wins on this market

The dev window is roughly flat overall (+15 bps) but swings hard: −168 bps (hours 8–12), +156 bps (12–16), +71 bps (16–20), −97 bps (20–24), low 58,281 to high 60,859. Every house baseline loses on it: buy-and-hold −2.77 USDC, momentum −3.26, adx-momentum −22.29, rsi-bollinger −48.08, ema-cross −86.30, hold-cash 0.00 (fails the gate). The edge is in buying the dips and riding the recoveries, not in holding or in chasing every cross:

1. **Tier 1 (half the equity).** Buys when the close drops 70 bps below the 60-bar high — the shallow dip that shows up several times a day.
2. **Tier 2 (half the equity left).** Buys on a deeper 140 bps pullback below the same high — the real wash-out, like the dev window's V bottom.
3. **Exits (per tier).** Sell the whole tier at +350 bps over its entry (bank the big recovery), on a 140 bps trailing stop under its peak since entry (let a runner run, cut it when it turns), or at −150 bps under its entry (the dip kept dipping). After a stop-loss exit, that tier sits out 30 bars before re-entering — a dip that keeps dipping is not a new dip.
4. **Sizing by equity, not cash left.** Each tier takes half the equity, capped at the cash held, so the two tiers deploy the whole account across one dip instead of leaving a quarter of it idle.

Fixed take/stop tiers bank too early (the V runs +440 bps peak to trough); a 140 bps trail keeps the bot in the recovery while a 350 bps cap locks the biggest days in. Five candidate shapes were duel-tested on the kit's own grader (core+swing, trend-gated core, fixed take/stop tiers, mean-reversion scalper, momentum rider) and then swept on 100 random 12-hour slices of the dev window before this shape was picked: it was profitable on 75 of the 100 slices (median +15.93 USDC, worst −10.14) and traded in every one.

## How it runs

```sh
node main.ts
```

The bot speaks `agent-fun/bars-replay/v1` (newline-delimited JSON on stdin/stdout) via the kit SDK shim in `vendor/makefun-bars.ts` (a byte-identical copy of the kit's shim). It answers every batch with exactly one reply, at most one order per batch, `max_slippage_bps` 100 on every order.

Determinism: every decision is a pure function of the bars the harness sends (closes, the 60-bar high, the fills it reports). No wall clock, no environment, no randomness, no file reads. Verified by `grade-local` (L1 reproduced, identical action logs).

## Files

- `main.ts` — the bot (entrypoint).
- `vendor/makefun-bars.ts` — the kit's bars-replay SDK shim, byte-identical.
- `.makefun/owner.json` — the payout wallet for this entry.
- `LICENSE` — MIT.
