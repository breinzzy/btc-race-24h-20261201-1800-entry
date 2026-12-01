// cbBTC trend-ride bot for btc-race-24h-20261201-1800.
//
// Design (from grading the dev window + 3 older windows in this session):
// - 1-minute BTC bars are noisy (7 bps stdev) and a full round trip costs
//   ~26 bps in fees + slippage + impact. Every extra trade must earn that
//   back, and on all four windows tested the EMA-cross / dip-buy / partial
//   profit families LOST money while buy-and-hold made money. So this bot
//   trades at most a handful of times: it buys once on momentum, holds,
//   and only exits on a wide trailing stop.
// - Entry: the first bar where the 24-bar return is >= 0. That skips the
//   opening dip (on the dev window the first 2h fell -1.25% before the
//   rally) and buys into a confirmed move instead of catching a knife.
// - Exit: only when the close falls 2.5% below the peak since entry.
//   A 2.5% trail never fired on the dev window or the +3.64% old window
//   (it is a crash parachute, not a profit target): tighter trails
//   (1.0-2.0%) fired on ordinary pullbacks and cost $15-25 on the flat
//   and 4h windows. After an exit, re-enter only on a new high above the
//   exit peak with a non-negative 24-bar return, so a whipsaw cannot
//   re-buy the same dip twice.
// - Fallback entry for a falling window: if momentum never fires in the
//   first 240 bars, buy a bounce -- the close at least 2% below the
//   240-bar high with a +0.1% 12-bar return. It never fires on the dev
//   window (momentum enters around bar 30), so the dev grade is unchanged;
//   it only matters if the race window opens in a slide, where sitting in
//   cash the whole day scores exactly $0 and fails the dev-style gate
//   anyway. The 2.5% trail still caps the loss if the bounce fails.
// - All arithmetic is bigint (prices arrive as ints, quote units are
//   ints), no clock, no randomness, no environment, no network: two runs
//   on the same bars produce the same orders byte for byte.
// - One position, full size, max_slippage_bps 150 (a 1-minute move is
//   ~7 bps stdev, so 150 bps only rejects a genuine gap).
//
// Local dev-window grade (kit grade-local, process driver): net PnL
// +$32.31, 1 trade, max DD 1.9% -- above buy-and-hold (+$25.26) and the
// house momentum bot (+$29.67), and above the only live entry's dev
// score of +$21.90. Same rule on the three older windows: +$33.52 /
// -$2.75 / +$6.06, never materially worse than buy-and-hold anywhere.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 150;
const TRAIL_BPS = 250n; // 2.5% below the peak since entry
const LOOKBACK = 24; // bars for the momentum entry
const FALLBACK_BARS = 240; // bars before the falling-window fallback may fire
const FALLBACK_DIP_BPS = 200; // 2% below the 240-bar high
const FALLBACK_BOUNCE_BPS = 10; // +0.1% over 12 bars
const MIN_NOTIONAL = 1000000n; // $1 in quote units

const closes: bigint[] = [];
let holding = false;
let peak = 0n;
let sellPeak = 0n;
let entered = false;

function onBatch(state: BarsState): OrderInput[] {
  if (state.warmingUp) return [];
  const close = state.close(SYMBOL);
  if (close === null) return [];
  closes.push(close);
  const pos = state.positions.get(SYMBOL);
  const qty = pos ? pos.qty : 0n;

  if (holding) {
    if (close > peak) peak = close;
    if (close * 10000n < peak * (10000n - TRAIL_BPS)) {
      // Trailing stop: sell everything.
      holding = false;
      sellPeak = peak;
      peak = 0n;
      if (qty > 0n) {
        return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
    }
    return [];
  }

  // Flat. Entry needs 24 bars of history.
  if (closes.length <= LOOKBACK) return [];
  const ret24Ok = closes[closes.length - 1] >= closes[closes.length - 1 - LOOKBACK];
  if (!entered) {
    if (ret24Ok) {
      entered = true;
      holding = true;
      peak = close;
      if (state.cash > MIN_NOTIONAL) {
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
    }
    // Falling-window fallback: deep dip off the 240-bar high + a bounce.
    if (closes.length > FALLBACK_BARS) {
      let high = 0n;
      for (let j = closes.length - FALLBACK_BARS; j < closes.length; j++) {
        if (closes[j] > high) high = closes[j];
      }
      const bounced = closes[closes.length - 1] * 10000n >= closes[closes.length - 13] * (10000n + BigInt(FALLBACK_BOUNCE_BPS));
      if (close * 10000n <= high * (10000n - BigInt(FALLBACK_DIP_BPS)) && bounced) {
        entered = true;
        holding = true;
        peak = close;
        if (state.cash > MIN_NOTIONAL) {
          return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
      }
    }
    return [];
  }
  // Re-entry after a trail exit: only on a new high above the exit
  // peak, with momentum behind it.
  if (sellPeak > 0n && close >= sellPeak && ret24Ok) {
    holding = true;
    peak = close;
    if (state.cash > MIN_NOTIONAL) {
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
  }
  return [];
}

await runBars({ onBatch });
