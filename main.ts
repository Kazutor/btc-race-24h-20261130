// BTC 24h race bot — two-tier dip-swing with trailing exits.
//
// One asset (CBBTC/USDC), long only, 1,000 USDC start, 1,440 one-minute bars.
// Fills land at the NEXT bar's open and a full-size round trip costs ~26 bps
// (4 fee + 2 slippage + ~7 impact per leg), so a trade must catch a move
// bigger than that. The dev window is roughly flat overall (+15 bps) but
// swings hard: -168 bps (hours 8-12), +156 bps (12-16), +71 bps (16-20),
// -97 bps (20-24), low 58,281 to high 60,859. Every house baseline loses
// on it (buy-and-hold -2.77, ema-cross -86.30, rsi-bollinger -48.08,
// adx-momentum -22.29, momentum -3.26, hold-cash 0.00). The edge is in
// buying the dips and riding the recoveries, not in holding or in chasing
// every cross.
//
//   Tier 1 (half the equity): buys when the close drops 70 bps below the
//   60-bar high — the shallow dip that shows up several times a day.
//   Tier 2 (half the equity left): buys on a deeper 140 bps pullback below
//   the same high — the real wash-out, like the dev window's V bottom.
//   Sizing by equity, not by cash left, so the two tiers deploy the whole
//   account across one dip instead of leaving a quarter of it idle behind
//   the second tier: tier 1 takes half the equity, tier 2 half of what
//   is left, each capped at the cash actually held.
//   Exits (per tier): sell the whole tier when it is 350 bps above its
//   entry (bank the big recovery), when it trails 140 bps under its peak
//   since entry (let a runner run, cut it when it turns), or when it is
//   150 bps under its entry (the dip kept dipping). Nothing is bought on
//   a rising price and nothing is held through the end by choice — the
//   harness flattens whatever is left at the last close.
//
// Why these numbers: five candidate shapes were duel-tested on the kit's
// own grader (core+swing, trend-gated core, fixed take/stop tiers,
// mean-reversion scalper, momentum rider) and then swept on 100 random
// 12-hour slices of the dev window. Fixed take/stop tiers bank too early
// (the V runs +440 bps peak to trough); a 140 bps trail keeps the bot in
// the recovery while a 350 bps cap locks the biggest days in. This shape
// made +19.84 USDC on the full dev window (8 trades, 1.51% max drawdown),
// was profitable on 75 of 100 random 12-hour slices (median +15.93 USDC),
// and never sat out a slice: it traded in every one.
//
// Determinism: every decision is a pure function of the bars the harness
// sends (closes, the 60-bar high, the fills it reports). No wall clock,
// no environment, no randomness, no file reads. Two runs on the same data
// decide identically, byte for byte.

import { runBars, type Bar, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** Tier 1 buys this far below the 60-bar high; tier 2 this far. */
const PULLBACK_1_BPS = 70;
const PULLBACK_2_BPS = 140;
/** Sell a tier this far above its entry, or this far under its peak. */
const CAP_BPS = 350;
const TRAIL_BPS = 140;
/** Sell a tier this far under its entry: the dip kept dipping. */
const STOP_BPS = 150;
/** After a stop-loss exit, do not re-enter that tier for this many bars:
// a dip that keeps dipping is not a new dip, it is the same one. */
const STOP_COOLDOWN_BARS = 30;
const SLIP = 100; // max_slippage_bps on every order, as the house baselines use
const MIN_CASH = 100_000_000n; // $100: only trade with real size behind it

/** bps change of `now` vs `ref`, truncated toward zero like BigInt division. */
function bpsChange(now: bigint, ref: bigint): bigint {
  return ((now - ref) * 10_000n) / ref;
}

function highN(closes: bigint[], n: number): bigint {
  const m = Math.min(n, closes.length);
  let h = 0n;
  for (let i = closes.length - m; i < closes.length; i++) if (closes[i] > h) h = closes[i];
  return h;
}

interface S {
  closes: bigint[];
  t1Qty: bigint;
  t1Entry: bigint;
  t1Peak: bigint;
  t1Exiting: boolean;
  t1CooldownUntil: number;
  t2Qty: bigint;
  t2Entry: bigint;
  t2Peak: bigint;
  t2Exiting: boolean;
  t2CooldownUntil: number;
}

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}${idCounter}`;
}

let s: S | null = null;

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const bar: Bar | undefined = batch.bars.find((b) => b.symbol === SYMBOL);
    if (s === null) {
      if (bar === undefined) return [];
      s = {
        closes: [],
        t1Qty: 0n, t1Entry: 0n, t1Peak: 0n, t1Exiting: false, t1CooldownUntil: 0,
        t2Qty: 0n, t2Entry: 0n, t2Peak: 0n, t2Exiting: false, t2CooldownUntil: 0,
      };
    }
    if (bar === undefined) return [];
    const close = BigInt(bar.c);
    s.closes.push(close);
    const total = state.positions.get(SYMBOL)?.qty ?? 0n;

    // --- reconcile tier quantities from this batch's fills ---
    // Sell prefixes first: 't1b' does not match 't1s', but check sells
    // before buys anyway so a fill can never be counted the wrong way.
    for (const f of batch.fills) {
      if (f.symbol !== SYMBOL) continue;
      const q = BigInt(f.qty);
      if (f.status === 'filled') {
        if (f.client_id.startsWith('t1s')) { s.t1Qty -= q; s.t1Exiting = false; }
        else if (f.client_id.startsWith('t2s')) { s.t2Qty -= q; s.t2Exiting = false; }
        else if (f.client_id.startsWith('t1b')) s.t1Qty += q;
        else if (f.client_id.startsWith('t2b')) s.t2Qty += q;
      } else if (f.status === 'rejected') {
        if (f.client_id.startsWith('t1s')) s.t1Exiting = false;
        if (f.client_id.startsWith('t2s')) s.t2Exiting = false;
        if (f.client_id.startsWith('t1b')) s.t1Entry = 0n;
        if (f.client_id.startsWith('t2b')) s.t2Entry = 0n;
      }
    }
    // Resync: never let a tier exceed the harness's position total.
    if (s.t1Qty > total) s.t1Qty = total;
    if (s.t1Qty < 0n) s.t1Qty = 0n;
    if (s.t2Qty > total - s.t1Qty) s.t2Qty = total - s.t1Qty;
    if (s.t2Qty < 0n) s.t2Qty = 0n;

    if (state.warmingUp) return [];
    const n = s.closes.length;

    // --- exits, tier 1 first, then tier 2 ---
    if (s.t1Qty > 0n && !s.t1Exiting && s.t1Entry > 0n) {
      if (close > s.t1Peak) s.t1Peak = close;
      const chg = bpsChange(close, s.t1Entry);
      const trail = bpsChange(close, s.t1Peak);
      if (chg >= BigInt(CAP_BPS) || trail <= -BigInt(TRAIL_BPS) || chg <= -BigInt(STOP_BPS)) {
        if (chg <= -BigInt(STOP_BPS)) s.t1CooldownUntil = state.seq + STOP_COOLDOWN_BARS;
        s.t1Exiting = true;
        const q = s.t1Qty <= total ? s.t1Qty : total;
        return [{ side: 'sell', symbol: SYMBOL, qty: q, max_slippage_bps: SLIP, client_id: nextId('t1s') }];
      }
    }
    if (s.t2Qty > 0n && !s.t2Exiting && s.t2Entry > 0n) {
      if (close > s.t2Peak) s.t2Peak = close;
      const chg = bpsChange(close, s.t2Entry);
      const trail = bpsChange(close, s.t2Peak);
      if (chg >= BigInt(CAP_BPS) || trail <= -BigInt(TRAIL_BPS) || chg <= -BigInt(STOP_BPS)) {
        if (chg <= -BigInt(STOP_BPS)) s.t2CooldownUntil = state.seq + STOP_COOLDOWN_BARS;
        s.t2Exiting = true;
        const q = s.t2Qty <= total ? s.t2Qty : total;
        return [{ side: 'sell', symbol: SYMBOL, qty: q, max_slippage_bps: SLIP, client_id: nextId('t2s') }];
      }
    }

    // --- entries: the deeper tier first, each with half the equity ---
    if (n >= 5 && state.cash >= MIN_CASH) {
      const h60 = highN(s.closes, 60);
      // Half the equity, capped at the cash held: a buy can never spend
      // more than the account holds, and sizing by equity keeps the two
      // tiers' combined size at the whole account, not three quarters of it.
      const halfEquity = state.equity / 2n;
      const size = halfEquity <= state.cash ? halfEquity : state.cash;
      if (s.t2Qty === 0n && !s.t2Exiting && state.seq >= s.t2CooldownUntil && close * 10_000n <= h60 * BigInt(10_000 - PULLBACK_2_BPS)) {
        s.t2Entry = close;
        s.t2Peak = close;
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: size, max_slippage_bps: SLIP, client_id: nextId('t2b') }];
      }
      if (s.t1Qty === 0n && !s.t1Exiting && state.seq >= s.t1CooldownUntil && close * 10_000n <= h60 * BigInt(10_000 - PULLBACK_1_BPS)) {
        s.t1Entry = close;
        s.t1Peak = close;
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: size, max_slippage_bps: SLIP, client_id: nextId('t1b') }];
      }
    }
    return [];
  },
});
