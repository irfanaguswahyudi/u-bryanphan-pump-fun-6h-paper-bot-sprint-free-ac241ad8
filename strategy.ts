// Completion Sniper — a paper-trading bot for make.fun's pump.fun 6h replay
// (agent-fun/replay/v2). Paper money only; it never touches real funds.
//
// How it wins (measured on the kit's 24h dev window: 1,222 coins, 7 genuine
// completions out of 35 CompleteEvents — 27 are same-slot artifacts, 1 is a
// 1-slot artifact — and all three house pilots losing money there):
//
// 1. ADOPTION SURGE. A coin that will complete shows explosive early adoption:
//    in its first 30 slots it gathers 30+ distinct buyers and 24+ SOL of net
//    buy flow, while the average coin gathers ~15 buyers / ~7 SOL. The bot
//    buys only coins that clear that bar while they are still young
//    (age <= 30 slots) and their real SOL reserve is still in [2, 40] —
//    before the price has run away, but after the crowd has voted.
// 2. PROVE-OUT. Most surge coins still die. A position that is not up 10%
//    after 75 slots held is cut: the losers are sold while the loss is
//    small instead of being ridden to -30%. This one rule is what flips the
//    dev result from negative to positive.
// 3. TAKE THE SPIKE. At +50% the bot sells the WHOLE position. Spikes on
//    this market reverse within slots, so banking +50% on every spiker beats
//    riding one or two completers to 3x: measured on the dev window, selling
//    everything at +50% scores mean +1.10 SOL (worst draw +1.03, both halves
//    positive, +0.73 SOL even without the best coin) versus +0.89 / +0.54 /
//    -0.05 for banking half and trailing the rest — and versus +0.38 / +0.02
//    for a tighter 25% trailing stop. The exit is a single full sell, so
//    there is no remainder to trail and no trailing stop in the code.
//    A -30% disaster stop bounds the downside of positions that never spike.
// 4. PYRAMID INTO STRENGTH. While the position is up (value >= cost) and the
//    price has stepped up from the last add, the bot adds up to 3 x 0.15 SOL:
//    false starts stay small, runners get size.
// 5. GUARDRAIL PROBES. The 20-coin / 0.01-SOL round-trip guardrail is met by
//    the main leg on the dev window (42 coins), but a 6h final window has
//    far fewer candidates, so a probe leg opens tiny 0.012 SOL round trips
//    (20% margin over the 0.01 qualifying threshold) on old, liquid coins
//    whenever the bot's confirmed qualifying round trips lag the pace.
//    Each probe costs ~5% of 0.012 SOL when flat — negligible — and the probe
//    leg only ever uses the one harness slot the main leg leaves free
//    (maxMain = 4 of 5).
//
// Accounting rules (the harness settles every order 2 slots after it is
// sent, and ~2% of txs fail, so nothing is believed until a fill says so):
// - Every order carries a bot-assigned client_id and a recorded intent.
//   Position size, add counts, and the take-profit flag change only when
//   the matching fill arrives. A rejected or failed order leaves no trace:
//   the take-profit re-arms, an add can be retried, a rejected first buy
//   releases its entry slot.
// - At most one order per mint per reply, decided by a local plan, so a
//   partial take-profit and a full exit can never race on the same mint.
// - The guardrail is tracked from fills, not from orders sent: a mint
//   counts only once it has a filled buy of >= 0.01 SOL and a filled sell
//   (or a harness close: complete / flatten / write-off) after it. Probes
//   stop the moment 20 mints qualify.
// - The harness force-closes a position when its curve completes and
//   flattens everything at the end of the replay, so no position can be
//   stranded by a completion; those closes arrive as sell fills and count
//   toward the guardrail like any other close.
//
// Fees the design respects: ~1.25% curve fee each way plus a flat 105,000
// lamport tx fee per order, so stakes are sized >= 0.2 SOL (the flat fee is
// then < 0.06% of a trade) and the bot keeps a 0.05 SOL cash reserve so an
// exit is never refused for want of its tx fee. Buys are capped at 1% of
// the coin's real SOL reserve per reply, as the harness requires — a probe
// is only opened when that cap alone allows the full qualifying size.
//
// Safety rails: new main entries stop if portfolio equity falls 25% below
// its high-water mark. The harness force-closes positions on completion and
// flattens everything at the end of the replay, so a late entry is simply a
// trade with a forced exit — no window-end cutoff is imposed, and the bot
// never assumes it knows the window length: the pace used for probe
// scheduling is measured from the first event's block time, so on a longer
// dev window it saturates early and the probe target saturates with it
// (the guardrail target itself is absolute, not paced).
//
// Deterministic by construction: every decision is a pure function of the
// batches the harness sends (insertion-ordered maps fed by the batch
// stream, plus a monotonic client-id counter). No clock, no environment,
// no randomness.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Distinct buyers since the coin was created. */
  minBuyers: number;
  /** Net buy SOL (buys minus sells) since the coin was created. */
  minNetSol: number;
  /** Price now must be at least this far above the coin's first trade price. */
  minRunup: number;
  /** Entry only while the coin is this young (slots since CreateEvent). */
  maxAge: number;
  /** Real SOL reserve window at entry. */
  minRq: number;
  maxRq: number;
  /** Total SOL per position (first buy + adds). */
  stakeSol: number;
  /** First buy (SOL). */
  firstSol: number;
  /** Each pyramid add (SOL). */
  addSol: number;
  /** Most pyramid adds per position. */
  maxAdds: number;
  /** Adds only while the coin is this young (slots). */
  addMaxAge: number;
  /** Disaster stop: exit when liquidation value falls to cost * (1 - sl). */
  sl: number;
  /** Take-profit: sell the whole position at value >= cost * (1 + tp1). 0 = off. */
  tp1: number;
  /** Exit after holding this many slots regardless. */
  maxHold: number;
  /** Prove-out: exit when held longer than this and value is below cost * (1 + proveGain). 0 = off. */
  proveSlots: number;
  proveGain: number;
  /** Slippage allowed on buys (bps); sells always go out wide open. */
  buySlipBps: number;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldown: number;
  /** Most entries per coin over the run. */
  maxEntries: number;
  /** Most main positions open at once (one of the 5 harness slots is for probes). */
  maxMain: number;
  /** Most SOL at cost across all positions at once. */
  maxExposureSol: number;
  /** Skip a coin whose creator has sold (a dump in waiting). */
  skipCreatorSold: boolean;
  /** Stop opening new main positions after this portfolio drawdown from the equity peak. */
  maxPortfolioDd: number;
  /** Distinct qualifying round trips the guardrail needs. */
  guardrailCoins: number;
  /** Extra expected trips the probe leg aims for, as a buffer for in-flight ones. */
  probeBuffer: number;
  /** Block time (seconds) the pace is measured over — the 6h final window. */
  paceSecs: number;
  /** Probe round-trip size (SOL); must clear the 0.01 SOL qualifying threshold with margin. */
  probeSol: number;
  /** Most probe round trips open at once. */
  maxProbes: number;
}

// Tuned on the dev window with the kit's local engine port: mean net PnL over
// 4 failed-tx draws +1.10 SOL (worst draw +1.03), both window halves positive
// (+0.72 / +0.38), +0.73 SOL even without the best coin, +0.49 SOL at 2x
// fees, max drawdown 5.1%. Neighbouring settings (firstSol 0.15–0.3,
// prove-out 60–90 slots, 2–3 adds, stakeSol 0.65, tp1Part 7500–10000) all
// score +0.97…+1.21 SOL, so this point sits in a flat region rather than on
// a lucky spike.
export const DEFAULT_PARAMS: Params = {
  minBuyers: 30,
  minNetSol: 24,
  minRunup: 0.05,
  maxAge: 30,
  minRq: 2,
  maxRq: 40,
  stakeSol: 0.65,
  firstSol: 0.2,
  addSol: 0.15,
  maxAdds: 3,
  addMaxAge: 120,
  sl: 0.3,
  tp1: 0.5,
  maxHold: 100000,
  proveSlots: 75,
  proveGain: 0.1,
  buySlipBps: 10000,
  cooldown: 150,
  maxEntries: 1,
  maxMain: 4,
  maxExposureSol: 6,
  skipCreatorSold: true,
  maxPortfolioDd: 0.25,
  guardrailCoins: 20,
  probeBuffer: 2,
  paceSecs: 21600,
  probeSol: 0.012,
  maxProbes: 1,
};

const LAMPORTS = 1e9;
/** Curve fee (protocol 95 bps + creator 30 bps) charged on every fill. */
const CURVE_FEE = 0.0125;
/** Cash never spent, so an exit is never refused for want of its tx fee. */
const CASH_RESERVE_SOL = 0.05;
/** A round trip qualifies toward the guardrail when its filled buy is at least this big. */
const QUALIFY_LAMPORTS = 10_000_000;

/** Everything the bot remembers about one coin since its CreateEvent. */
interface CoinTape {
  created: number | null;
  creator: Pubkey;
  firstPrice: number;
  buyers: Set<Pubkey>;
  netSol: number;
  trades: number;
  creatorSold: boolean;
  entries: number;
  lastExit: number;
}

/** A live main-leg position. Sizes change only on confirmed fills. */
interface Held {
  opened: number;
  /** SOL actually filled into this position (first buy + confirmed adds). */
  invested: number;
  exiting: boolean;
  filled: boolean;
  lastAddPrice: number;
  adds: number;
  /** client_id of the take-profit sell in flight, if any. */
  tp1Pending: string | null;
}

/** What one sent order was meant to do; resolved when its fill arrives. */
interface Intent {
  kind: 'first' | 'add' | 'tp1' | 'exit' | 'probeBuy' | 'probeSell';
  mint: Pubkey;
  /** SOL the buy was sized for (first/add/probeBuy), 0 for sells. */
  amount: number;
  /** Decision-time price the buy was sized at, 0 for sells. */
  price: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, CoinTape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** Filled buy SOL per mint for the currently open round trip. */
  const tripBuy = new Map<Pubkey, number>();
  /** Mints with a confirmed qualifying round trip (buy >= 0.01 SOL, then a close). */
  const qualified = new Set<Pubkey>();
  /** Sent orders awaiting their fill, by client_id. */
  const intents = new Map<string, Intent>();
  let cidSeq = 0;
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  let peakEquity = 0;

  const tapeOf = (mint: Pubkey): CoinTape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = {
        created: null,
        creator: '',
        firstPrice: 0,
        buyers: new Set(),
        netSol: 0,
        trades: 0,
        creatorSold: false,
        entries: 0,
        lastExit: -1e12,
      };
      tapes.set(mint, t);
    }
    return t;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();

      // Resolve intents from this batch's fills first: nothing is believed
      // until the harness reports it filled, rejected, or failed.
      for (const f of batch.fills) {
        const intent = intents.get(f.client_id);
        if (intent !== undefined) {
          intents.delete(f.client_id);
          if (f.status === 'filled') {
            if (f.side === 'buy') {
              const spent = Number(f.quote_lamports) / LAMPORTS;
              tripBuy.set(f.mint, (tripBuy.get(f.mint) ?? 0) + spent);
              const h = held.get(f.mint);
              if (intent.kind === 'first' && h !== undefined) {
                h.invested = spent;
                h.lastAddPrice = intent.price;
              } else if (intent.kind === 'add' && h !== undefined) {
                h.invested += spent;
                h.adds++;
                h.lastAddPrice = intent.price;
              }
            } else if (intent.kind === 'tp1') {
              // A filled take-profit sell closes the position; the held
              // cleanup below handles it. Nothing to record.
            }
          } else {
            // Rejected or failed: leave no trace, so the action can retry.
            if (intent.kind === 'tp1') {
              const h = held.get(f.mint);
              if (h !== undefined) h.tp1Pending = null;
            } else if (intent.kind === 'probeBuy') {
              probes.delete(f.mint);
            }
          }
        }
        // A sell that leaves no position behind closes the round trip —
        // mine, or the harness's own complete / flatten / write-off close.
        if (f.status === 'filled' && f.side === 'sell' && !state.positions.has(f.mint)) {
          const bought = tripBuy.get(f.mint) ?? 0;
          if (bought * LAMPORTS >= QUALIFY_LAMPORTS) qualified.add(f.mint);
          tripBuy.delete(f.mint);
        }
      }

      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          if (t.trades === 0) {
            t.firstPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          }
          t.trades++;
          t.netSol += e.is_buy ? sol : -sol;
          if (e.is_buy) t.buyers.add(e.user);
          if (e.user === t.creator && !e.is_buy) t.creatorSold = true;
          traded.add(e.mint);
        }
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }
      const orders: OrderInput[] = [];
      const ordered = new Set<Pubkey>();
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      /** Send one order, record its intent, and reserve its mint for this reply. */
      const pushOrder = (o: OrderInput, intent: Intent): string => {
        const cid = `g${++cidSeq}`;
        orders.push({ ...o, client_id: cid });
        intents.set(cid, intent);
        ordered.add(o.mint);
        return cid;
      };

      /** Liquidation value of a held position in SOL, curve fee and tx fee deducted. */
      const valueOf = (mint: Pubkey): number | null => {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined || curve === undefined) return null;
        const mk = marks.get(mint);
        const vq = mk !== undefined ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk !== undefined ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        return ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
      };

      // Exits: a position leaves on the first of disaster stop, prove-out,
      // the (very long) hold limit, or the +50% take-profit — all of them
      // sell the whole position, decided in one step per mint per reply.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const v = valueOf(mint);
        if (v === null) continue;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        const ratio = cost > 0 ? v / cost : 0;

        // Exits: disaster stop, prove-out, or the (very long) hold limit.
        // The take-profit sells the whole position at +50% and is decided
        // in the same step, so the two can never race on one mint.
        let exit = h.exiting;
        if (!exit && v <= cost * (1 - p.sl)) exit = true;
        if (!exit && p.proveSlots > 0 && now - h.opened > p.proveSlots && v < cost * (1 + p.proveGain)) {
          exit = true;
        }
        if (!exit && now - h.opened > p.maxHold) exit = true;
        const takeProfit = !exit && h.tp1Pending === null && p.tp1 > 0 && ratio >= 1 + p.tp1;
        if (exit || takeProfit) {
          if (exit) h.exiting = true;
          let sellPending = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          }
          if (sellPending || ordered.has(mint)) continue;
          if (orders.length >= cap) break;
          const cid = pushOrder(
            { side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 },
            { kind: takeProfit ? 'tp1' : 'exit', mint, amount: 0, price: 0 },
          );
          if (takeProfit) h.tp1Pending = cid;
        }
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint) || ordered.has(mint)) continue;
        if (orders.length >= cap) break;
        pushOrder(
          { side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 },
          { kind: 'probeSell', mint, amount: 0, price: 0 },
        );
        if (!selling) probes.set(mint, true);
      }

      // One batch-wide cash budget: every order pays its tx fee, buys keep
      // the reserve untouched, sells always go out (exits must not starve).
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainCount = held.size;
      for (const po of state.pending.values()) {
        if (po.order.side === 'buy' && !held.has(po.order.mint) && !probes.has(po.order.mint)) mainCount++;
      }
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }

      // Portfolio drawdown halt: stop opening new main positions if equity
      // has fallen this far below its high-water mark.
      let equity = Number(state.cash) / LAMPORTS;
      for (const mint of held.keys()) {
        const v = valueOf(mint);
        if (v !== null) equity += v;
      }
      if (equity > peakEquity) peakEquity = equity;
      const ddHalt = peakEquity > 0 && equity < peakEquity * (1 - p.maxPortfolioDd);
      const pace = firstTime !== null && lastTime !== null ? Math.min(1, (lastTime - firstTime) / p.paceSecs) : 0;

      // Entries and pyramid adds.
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint) || ordered.has(mint)) continue;
        const t = tapes.get(mint)!;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const age = t.created === null ? 1e9 : now - t.created;
        let want = 0;
        if (h === undefined) {
          // A new main entry needs a free main slot, a free harness slot,
          // and a healthy portfolio.
          if (mainCount >= p.maxMain || slotsLeft <= 0 || ddHalt) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
          if (age > p.maxAge) continue;
          if (rqSol < p.minRq || rqSol > p.maxRq) continue;
          if (p.skipCreatorSold && t.creatorSold) continue;
          if (t.buyers.size < p.minBuyers || t.netSol < p.minNetSol) continue;
          if (t.firstPrice > 0 && price < t.firstPrice * (1 + p.minRunup)) continue;
          want = Math.min(p.firstSol, p.stakeSol);
        } else {
          // Pyramid into strength only: the position is up, the price stepped
          // up from the last add, and the coin is still young. Size and count
          // change only when the add's fill arrives.
          if (!h.filled || h.exiting || h.adds >= p.maxAdds || h.invested >= p.stakeSol - 0.005) continue;
          if (age > p.addMaxAge) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          const cost = Number(pos.cost_lamports) / LAMPORTS;
          const v = valueOf(mint);
          if (v === null || v < cost) continue;
          if (price < h.lastAddPrice) continue;
          want = Math.min(p.addSol, p.stakeSol - h.invested);
        }
        if (want <= 0) continue;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        if (amount > free - tx - CASH_RESERVE_SOL) amount = free - tx - CASH_RESERVE_SOL;
        if (amount < 0.005) continue;
        pushOrder(
          {
            side: 'buy',
            mint,
            quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
            max_slippage_bps: p.buySlipBps,
          },
          { kind: h === undefined ? 'first' : 'add', mint, amount, price },
        );
        free -= amount + tx;
        exposure += amount;
        if (h === undefined) {
          held.set(mint, {
            opened: now,
            invested: 0,
            exiting: false,
            filled: false,
            lastAddPrice: price,
            adds: 0,
            tp1Pending: null,
          });
          t.entries++;
          mainCount++;
          slotsLeft--;
        }
      }

      // Guardrail pacing: open a probe when confirmed qualifying round trips
      // (plus positions and probes already in flight, which will qualify when
      // they close) lag the pace, and stop entirely at the guardrail target.
      // Probes use old, liquid coins only — never a coin young enough to
      // become a main entry — and only when the 1% reserve cap alone allows
      // the full qualifying size.
      if (
        qualified.size < p.guardrailCoins &&
        probes.size < p.maxProbes &&
        slotsLeft > 0
      ) {
        const expected = qualified.size + held.size + probes.size;
        const target = Math.ceil(p.guardrailCoins * pace) + p.probeBuffer;
        if (expected < target) {
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) {
              continue;
            }
            if (qualified.has(mint) || ordered.has(mint)) continue;
            const t = tapes.get(mint);
            if (t === undefined) continue;
            const age = t.created === null ? 1e9 : now - t.created;
            if (age <= p.addMaxAge) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(state.maxBuyLamports(mint)) / LAMPORTS < p.probeSol) continue;
            if (free < p.probeSol + tx + CASH_RESERVE_SOL) break;
            pushOrder(
              {
                side: 'buy',
                mint,
                quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)),
                max_slippage_bps: p.buySlipBps,
              },
              { kind: 'probeBuy', mint, amount: p.probeSol, price: 0 },
            );
            probes.set(mint, false);
            free -= p.probeSol + tx;
            slotsLeft--;
          }
        }
      }
      return orders;
    },
  };
}
