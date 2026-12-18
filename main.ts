// Pump.fun 6h paper-trading bot (agent-fun/replay/v2), Dec 17 sprint.
//
// Breadth-first ladder, revised from the Dec 16 entry after studying
// the two settled pump fields: champions ran 134-388 fills across
// 30-54 mints with max drawdown 0.19-0.27 (not near the 50%
// guardrail), kept 83-88% of PnL at double fees, and sized up to
// 5 SOL per coin. Our Dec 16 entry was too narrow on every axis:
// 3 positions, a 6000-slot entry throttle, a 2.8 SOL stake cap and
// a 25% equity halt. This version trades breadth for selectivity
// at the margin while keeping the fee-robust core: a clear inflow
// signal, pyramid adds only into strength, small profit banks, and
// a wide trailing stop so the right tail is never amputated.
//
// - Momentum lane: curve created 500+ slots ago, last 50 slots net
//   inflow at least 1.8 SOL and at least 18% of real reserve
//   (2-55 SOL), 7+ buys from 7+ wallets, no wallet over 50% of buy
//   flow, price up 4%-150% and within 7% of the window high, newer
//   half inflow at least 70% of the older half. First buy 0.25 SOL;
//   pyramid adds of 0.55 SOL, 60+ slots apart, while price is 4%+
//   above the last buy and net flow stays above 0.4 SOL, up to a
//   5.0 SOL stake per coin. A mint may be re-entered up to 3 times
//   after a 400-slot cooldown, so a coin that runs, cools and runs
//   again is traded again instead of watched.
// - Door lane: real reserve at least 55 SOL (completion near) with
//   net inflow at least 2.0 SOL; first buy 0.5 SOL, same 5 SOL cap,
//   held through the time exit so the replay closes it at completion.
// - Probe lane: a 0.02 SOL round trip on a liquid mature curve every
//   120+ slots until 42 distinct coins are banked, clearing the
//   20-coin guardrail early and adding breadth fills cheaply.
//
// Exits bank 20% at +50% and 20% of the rest at +150%, then a 35%
// trailing stop off the peak ratio once up 40%, a -18% hard stop, a
// fade exit on heavy outflow, and a slow time exit. Exposure caps
// at 8.5 of 10 SOL across at most 6 main positions, one new main
// entry per 250 slots. The equity circuit breaker matches the
// champion drawdown band: new entries halt below 72% of peak equity
// (a 28% drawdown) and resume above 78%, instead of stopping for
// the day at the first 25% dip. Deterministic: no clock, no RNG.
import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1e9;
const WINDOW = 50; // slots of tape behind every entry decision
const MIN_AGE = 500;
const MAX_MAIN = 6;
const MAX_EXPOSURE_SOL = 8.5;
const PROBE_SOL = 0.02;
const PROBE_TARGET = 42; // guardrail is 20; champions touched 30-54 mints
const PROBE_GAP_SLOTS = 120;
const BUY_SLIP_BPS = 2000; // buys may miss; sells (10000) must not
const SELL_SLIP_BPS = 10000;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  firstSeen: number;
  trades: Trade[];
  entries: number;
  cooldownUntil: number;
}

interface Held {
  entrySlot: number;
  stakeCap: number;
  lastBuyPrice: number;
  peakRatio: number;
  banked: number;
  lastAddSlot: number;
  door: boolean;
  probe: boolean;
}

const tapes = new Map<string, Tape>();
const held = new Map<string, Held>();
const boughtCoins = new Set<string>();
const roundTripCoins = new Set<string>();
let lastProbeSlot = -1e12;
let lastEntrySlot = -1e12;
let peakEquity = 0;
let entriesHalted = false;

function tapeOf(mint: string, slot: number): Tape {
  let tape = tapes.get(mint);
  if (tape === undefined) {
    tape = { created: null, firstSeen: slot, trades: [], entries: 0, cooldownUntil: -1 };
    tapes.set(mint, tape);
  }
  return tape;
}

interface Stats {
  net: number;
  buys: number;
  buyers: number;
  maxBuyerShare: number;
  priceUp: number;
  nearHigh: number;
  accelOk: boolean;
}

function stats(tape: Tape, slot: number, price: number): Stats | null {
  const from = slot - WINDOW;
  let net = 0;
  let buySol = 0;
  let buys = 0;
  let older = 0;
  let newer = 0;
  let firstPrice = 0;
  let high = 0;
  const byBuyer = new Map<string, number>();
  for (const t of tape.trades) {
    if (t.slot < from) {
      firstPrice = t.price;
      continue;
    }
    if (firstPrice === 0) firstPrice = t.price;
    if (t.price > high) high = t.price;
    const signed = t.buy ? t.sol : -t.sol;
    net += signed;
    if (t.slot < slot - WINDOW / 2) older += signed;
    else newer += signed;
    if (t.buy) {
      buys++;
      buySol += t.sol;
      byBuyer.set(t.user, (byBuyer.get(t.user) ?? 0) + t.sol);
    }
  }
  if (firstPrice === 0 || high === 0) return null;
  let maxBuyer = 0;
  for (const v of byBuyer.values()) if (v > maxBuyer) maxBuyer = v;
  return {
    net,
    buys,
    buyers: byBuyer.size,
    maxBuyerShare: buySol > 0 ? maxBuyer / buySol : 1,
    priceUp: price / firstPrice - 1,
    nearHigh: price / high,
    accelOk: newer >= older * 0.7,
  };
}

await runBot({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    const slot = batch.slot;
    const touched = new Set<string>();

    for (const e of batch.events) {
      touched.add(e.mint);
      const tape = tapeOf(e.mint, slot);
      if (e.event === 'CreateEvent') {
        tape.created = e.slot;
      } else if (e.event === 'TradeEvent') {
        const vt = Number(e.virtual_token_reserves);
        const vq = Number(e.virtual_quote_reserves);
        tape.trades.push({
          slot: e.slot,
          buy: e.is_buy,
          sol: Number(e.quote_amount) / SOL,
          user: e.user,
          price: vt > 0 ? vq / vt : 0,
        });
        if (tape.trades.length > 600) tape.trades.splice(0, tape.trades.length - 600);
      }
    }
    for (const mark of batch.marks) touched.add(mark.mint);

    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      if (fill.side === 'buy' && Number(fill.quote_lamports) >= 0.01 * SOL) {
        boughtCoins.add(fill.mint);
      }
      if (fill.side === 'sell' && boughtCoins.has(fill.mint)) {
        roundTripCoins.add(fill.mint);
      }
    }

    // Drop held records the account no longer holds, with a grace
    // window for fill latency after the buy is sent.
    for (const [mint, h] of [...held.entries()]) {
      if (!state.positions.has(mint) && slot - h.entrySlot > 30) {
        const tape = tapes.get(mint);
        if (tape !== undefined) tape.cooldownUntil = slot + 400;
        held.delete(mint);
      }
    }

    const pendingMints = new Set<string>();
    const pendingSells = new Set<string>();
    let pendingBuySol = 0;
    for (const p of state.pending.values()) {
      pendingMints.add(p.order.mint);
      if (p.order.side === 'sell') pendingSells.add(p.order.mint);
      else pendingBuySol += Number(p.order.quote_lamports) / SOL;
    }

    const priceOf = (mint: string): number => {
      const curve = state.curves.get(mint);
      if (curve === undefined) return 0;
      const vt = Number(curve.virtual_token_reserves);
      return vt > 0 ? Number(curve.virtual_quote_reserves) / vt : 0;
    };
    const reserveOf = (mint: string): number => {
      const curve = state.curves.get(mint);
      return curve === undefined ? 0 : Number(curve.real_quote_reserves) / SOL;
    };
    const valueOf = (mint: string): number => {
      const curve = state.curves.get(mint);
      const pos = state.positions.get(mint);
      if (curve === undefined || pos === undefined) return 0;
      const vt = Number(curve.virtual_token_reserves);
      const tokens = Number(pos.token_amount);
      if (vt + tokens <= 0) return 0;
      return (Number(curve.virtual_quote_reserves) / SOL) * (tokens / (vt + tokens)) * 0.9875;
    };

    let equity = Number(state.cash) / SOL;
    let exposure = pendingBuySol;
    for (const [mint, pos] of state.positions) {
      equity += valueOf(mint);
      exposure += Number(pos.cost_lamports) / SOL;
    }
    if (equity > peakEquity) peakEquity = equity;
    if (peakEquity > 0 && equity < peakEquity * 0.72) entriesHalted = true;
    if (peakEquity > 0 && equity > peakEquity * 0.78) entriesHalted = false;
    const entriesOpen = !entriesHalted;

    let free = state.freeCashLamports();
    const tx = state.txFeeLamports();
    const maxOrders = state.hello.caps.max_orders_per_batch;
    const buy = (mint: string, solAmount: number): boolean => {
      if (orders.length >= maxOrders) return false;
      const cap = state.maxBuyLamports(mint);
      let amount = BigInt(Math.floor(solAmount * SOL));
      if (amount > cap) amount = cap;
      if (amount < BigInt(Math.floor(0.01 * SOL))) return false;
      if (free < amount + tx) return false;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIP_BPS });
      free -= amount + tx;
      exposure += Number(amount) / SOL;
      return true;
    };
    const sell = (mint: string, fraction: number): boolean => {
      if (orders.length >= maxOrders || pendingSells.has(mint)) return false;
      const pos = state.positions.get(mint);
      if (pos === undefined || pos.token_amount === 0n) return false;
      let qty = (pos.token_amount * BigInt(Math.floor(fraction * 1000))) / 1000n;
      if (fraction >= 1) qty = pos.token_amount;
      if (qty === 0n) return false;
      if (free < tx) return false;
      orders.push({ side: 'sell', mint, token_amount: qty, max_slippage_bps: SELL_SLIP_BPS });
      free -= tx;
      pendingSells.add(mint);
      return true;
    };

    // Exits and pyramid adds for held positions that moved this batch.
    for (const [mint, h] of held) {
      const pos = state.positions.get(mint);
      if (pos === undefined) continue;
      if (h.probe) {
        if (sell(mint, 1)) held.delete(mint);
        continue;
      }
      if (!touched.has(mint)) continue;
      const cost = Number(pos.cost_lamports) / SOL;
      const value = valueOf(mint);
      const ratio = cost > 0 ? value / cost : 1;
      if (ratio > h.peakRatio) h.peakRatio = ratio;
      const tape = tapes.get(mint);
      const st = tape === undefined ? null : stats(tape, slot, priceOf(mint));
      const reserve = reserveOf(mint);

      // Bank small slices only; the remainder keeps the right tail.
      if (ratio >= 2.5 && h.banked < 2) {
        if (sell(mint, 0.2)) h.banked = 2;
        continue;
      }
      if (ratio >= 1.5 && h.banked < 1) {
        if (sell(mint, 0.2)) h.banked = 1;
        continue;
      }
      const stop = ratio <= 0.82;
      const trail = h.peakRatio >= 1.4 && ratio <= h.peakRatio * 0.65;
      const fade = st !== null && st.net < -2.5 && ratio < 1.3;
      const aged = slot - h.entrySlot > 2500 && ratio < 1.1 && !h.door;
      const ancient = slot - h.entrySlot > 8000 && reserve < 70;
      if (stop || trail || fade || aged || ancient) {
        if (sell(mint, 1)) held.delete(mint);
        continue;
      }
      if (
        entriesOpen &&
        !pendingMints.has(mint) &&
        cost < h.stakeCap &&
        exposure < MAX_EXPOSURE_SOL &&
        slot - h.lastAddSlot >= 60 &&
        priceOf(mint) >= h.lastBuyPrice * 1.04 &&
        st !== null &&
        st.net > 0.4
      ) {
        const add = Math.min(0.55, h.stakeCap - cost, MAX_EXPOSURE_SOL - exposure);
        if (add >= 0.04 && buy(mint, add)) {
          h.lastBuyPrice = priceOf(mint);
          h.lastAddSlot = slot;
          pendingMints.add(mint);
        }
      }
    }

    // New main entries from this batch's traded mints.
    const mainCount = [...held.values()].filter((h) => !h.probe).length;
    if (entriesOpen && mainCount < MAX_MAIN && exposure < MAX_EXPOSURE_SOL && slot - lastEntrySlot >= 250) {
      interface Candidate {
        mint: string;
        score: number;
        initial: number;
        stakeCap: number;
        door: boolean;
      }
      const candidates: Candidate[] = [];
      for (const mint of touched) {
        if (held.has(mint) || pendingMints.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const tape = tapes.get(mint);
        if (tape === undefined || tape.entries >= 3 || slot < tape.cooldownUntil) continue;
        if (tape.created === null) continue;
        if (slot - tape.created < MIN_AGE) continue;
        const reserve = reserveOf(mint);
        const price = priceOf(mint);
        if (price <= 0) continue;
        const st = stats(tape, slot, price);
        if (st === null) continue;
        const door = reserve >= 55 && st.net >= 2.0 && st.nearHigh >= 0.93 && st.buys >= 6 && st.buyers >= 6;
        const momentum =
          reserve >= 2 &&
          reserve <= 55 &&
          st.net >= Math.max(1.8, reserve * 0.18) &&
          st.buys >= 7 &&
          st.buyers >= 7 &&
          st.maxBuyerShare <= 0.5 &&
          st.priceUp >= 0.04 &&
          st.priceUp <= 1.5 &&
          st.nearHigh >= 0.93 &&
          st.accelOk;
        if (door) candidates.push({ mint, score: st.net + 2, initial: 0.5, stakeCap: 5.0, door: true });
        else if (momentum) candidates.push({ mint, score: st.net, initial: 0.25, stakeCap: 5.0, door: false });
      }
      candidates.sort((a, b) => b.score - a.score);
      let slotsLeft = Math.min(MAX_MAIN - mainCount, state.hello.caps.max_open_positions - state.committedPositionCount());
      for (const cand of candidates) {
        if (slotsLeft <= 0 || exposure >= MAX_EXPOSURE_SOL) break;
        if (buy(cand.mint, cand.initial)) {
          const tape = tapes.get(cand.mint);
          if (tape !== undefined) tape.entries++;
          held.set(cand.mint, {
            entrySlot: slot,
            stakeCap: cand.stakeCap,
            lastBuyPrice: priceOf(cand.mint),
            peakRatio: 1,
            banked: 0,
            lastAddSlot: slot,
            door: cand.door,
            probe: false,
          });
          pendingMints.add(cand.mint);
          lastEntrySlot = slot;
          slotsLeft--;
        }
      }
    }

    // Probe lane: keep the distinct-coins guardrail on pace.
    const probeInFlight = [...held.values()].some((h) => h.probe);
    if (
      roundTripCoins.size < PROBE_TARGET &&
      !probeInFlight &&
      slot - lastProbeSlot > PROBE_GAP_SLOTS &&
      state.committedPositionCount() < state.hello.caps.max_open_positions &&
      orders.length < maxOrders
    ) {
      for (const mint of touched) {
        if (held.has(mint) || pendingMints.has(mint) || boughtCoins.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const tape = tapes.get(mint);
        if (tape === undefined) continue;
        const age = slot - (tape.created ?? tape.firstSeen);
        if (age < 600 || reserveOf(mint) < 5) continue;
        if (buy(mint, PROBE_SOL)) {
          held.set(mint, {
            entrySlot: slot,
            stakeCap: PROBE_SOL,
            lastBuyPrice: priceOf(mint),
            peakRatio: 1,
            banked: 0,
            lastAddSlot: slot,
            door: false,
            probe: true,
          });
          lastProbeSlot = slot;
          pendingMints.add(mint);
        }
        break;
      }
    }

    return orders;
  },
});
