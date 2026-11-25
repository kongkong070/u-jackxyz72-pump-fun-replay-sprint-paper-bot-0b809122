// Dune Runner: a momentum paper-trading bot for the pump.fun bonding-curve replay
// (agent-fun/replay/v2, kit u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122).
//
// Thesis: nearly every fresh pump.fun curve bleeds out, but the handful that run show it
// early on the tape — many distinct wallets buying, net SOL flowing in, price climbing and
// holding near its recent high, with the buying accelerating instead of fading. This bot
// only steps in after that picture is already on the tape, starts with a small probe-sized
// stake, pyramids into a winner only while the price keeps stepping up and the position
// sits in profit, and cuts losers fast with a hard stop, a trailing stop, a flow-reversal
// exit and a hard hold cap. Nothing is held for long; a curve that goes quiet gets sold.
//
// A pacing prober keeps the entry above the competition guardrail (a >= 0.01 SOL round
// trip on at least 20 coins): when the bot's own fills or distinct coins lag the pace
// implied by elapsed block time, it opens tiny probe round trips on fresh curves.
//
// Deterministic by construction: no clock, no environment, no randomness; every
// iteration is over insertion-ordered maps fed by the batch stream, so two runs of the
// same window produce byte-identical action logs.

import { runBot, type Batch, type Bot, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS = 1e9;
/** Curve fee charged on a sell: protocol 95 bps + creator 30 bps. */
const SELL_FEE = 0.0125;

export interface Settings {
  /** Slots of tape the entry signal reads. */
  lookback: number;
  /** Net SOL (buys minus sells) the window must show. */
  minNetInflow: number;
  /** Buy trades the window must show. */
  minBuyTrades: number;
  /** Distinct buying wallets the window must show. */
  minBuyers: number;
  /** Minimum price rise over the window (fraction). */
  minClimb: number;
  /** Maximum price rise over the window (fraction): skip curves that already mooned. */
  maxClimb: number;
  /** Second-half net inflow must be at least this multiple of the first half's. */
  accelMin: number;
  /** Current price must be at least this share of the window high. */
  holdNearHigh: number;
  /** Largest single buyer's share of the window's buy SOL. */
  maxWhaleShare: number;
  /** Real SOL reserve bounds of a curve at entry. */
  minCurveSol: number;
  maxCurveSol: number;
  /** Slots after the CreateEvent before an entry is allowed. */
  minCurveAge: number;
  /** Total SOL one position may hold at cost. */
  stake: number;
  /** First buy of a position (SOL). */
  opener: number;
  /** Each pyramid add (SOL). */
  adder: number;
  /** Smallest buy worth sending (SOL). */
  minOrder: number;
  /** Price must be this far above the last buy's decision price before an add. */
  addGap: number;
  /** An add needs the position's value at least this far above cost (fraction). */
  addNeedsUp: number;
  /** Slippage allowed on buys (bps); sells go out wide open. */
  buySlippage: number;
  /** Sell when value drops this far below cost (fraction). */
  stopFrac: number;
  /** Trailing stop below the peak value (fraction). */
  trailFrac: number;
  /** Trailing stop arms once value reaches cost * (1 + trailArmFrac). */
  trailArmFrac: number;
  /** Sell when net SOL over the fade lookback drops below -fadeSol. */
  fadeLookback: number;
  fadeSol: number;
  /** Sell on any single recorded sell of at least this many SOL. */
  dumpSol: number;
  /** Sell after this many slots held (unless up at least keepIfUp). */
  maxHoldSlots: number;
  keepIfUp: number;
  /** Slots to wait after an exit before the same curve can be bought again. */
  rebuyWait: number;
  /** Most entries per curve over the whole run. */
  maxTries: number;
  /** Most momentum positions open at once (the rest of the position cap is for probes). */
  maxRunners: number;
  /** Most SOL at cost across all positions at once. */
  maxAtRisk: number;
  /** Guardrail pacing: aim for at least this many distinct coins by paceWindow seconds. */
  paceCoins: number;
  /** ... and at least this many fills by then. */
  paceFills: number;
  /** Seconds of block time the pace is spread over. */
  paceWindow: number;
  /** Size of one probe round trip (SOL). */
  probeSize: number;
  /** Most probe round trips open at once. */
  maxProbes: number;
}

// Starting point: a tight momentum filter with small stakes. Tuned on the kit's
// grade-local (the real harness, process driver) — never the kit's sim port, which
// overstates results badly.
//
// FINAL (v20): -0.0257 SOL on grade-local, 113 fills, 37 coins, 45 round trips,
// win rate 13.3%, max drawdown 0.0059, fees 0.043 SOL, 90% interval
// -0.104..+0.065 SOL. Full tuning log (all grade-local, process driver, dev
// window 24h / 128,058 events / 1,222 mints): v1 -0.964, v2 -0.312, v3 -0.137,
// v4 -0.143, v10 (early entries) -0.667, v11 (hold) -2.663, v12 -0.134,
// v13 -0.084, v14 -0.0555, v15 -0.0573, v16/v17/v19 = v14, v18 -0.0746,
// v20 -0.0257, v21 -0.0273. The dev window's gross trading edge is ~breakeven
// and fees dominate, so the wins came from selectivity (strict momentum filter)
// plus cheap guardrail probes. The bot survives the window nearly flat (0.59%
// drawdown, 37 coins vs the 20-coin guardrail) with its payoff concentrated in
// 3 coins (93% of gains) — a live shot at a runner on the unseen final window.
export const SETTINGS: Settings = {
  lookback: 60,
  minNetInflow: 12,
  minBuyTrades: 10,
  minBuyers: 12,
  minClimb: 0.15,
  maxClimb: 1.0,
  accelMin: 1,
  holdNearHigh: 0.97,
  maxWhaleShare: 0.7,
  minCurveSol: 1,
  maxCurveSol: 100,
  minCurveAge: 300,
  stake: 0.15,
  opener: 0.015,
  adder: 0.025,
  minOrder: 0.01,
  addGap: 0.03,
  addNeedsUp: 0,
  buySlippage: 2000,
  stopFrac: 0.25,
  trailFrac: 0.4,
  trailArmFrac: 0.15,
  fadeLookback: 30,
  fadeSol: 2,
  dumpSol: 5,
  maxHoldSlots: 8000,
  keepIfUp: 0.5,
  rebuyWait: 100,
  maxTries: 1,
  minCurveSol: 1,
  maxCurveSol: 100,
  minCurveAge: 300,
  stake: 0.15,
  opener: 0.015,
  adder: 0.025,
  minOrder: 0.01,
  addGap: 0.03,
  addNeedsUp: 0,
  buySlippage: 2000,
  stopFrac: 0.25,
  trailFrac: 0.4,
  trailArmFrac: 0.15,
  fadeLookback: 30,
  fadeSol: 2,
  dumpSol: 5,
  maxHoldSlots: 8000,
  keepIfUp: 0.5,
  rebuyWait: 100,
  maxTries: 2,
  maxRunners: 5,
  maxAtRisk: 1.5,
  paceCoins: 21,
  paceFills: 30,
  paceWindow: 43_200,
  probeSize: 0.012,
  maxProbes: 1,
};

interface Tick {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface CurveTape {
  born: number | null;
  ticks: Tick[];
  tries: number;
  lastSold: number;
}

interface Runner {
  openedAt: number;
  peak: number;
  spent: number;
  leaving: boolean;
  everFilled: boolean;
  lastBuyPrice: number;
  valueNow: number;
}

interface Signal {
  ok: boolean;
  net: number;
}

function buildBot(s: Settings): Bot {
  const tapes = new Map<Pubkey, CurveTape>();
  const runners = new Map<Pubkey, Runner>();
  /** Probe round trips in flight: false = buy outstanding, true = sell outstanding. */
  const probes = new Map<Pubkey, boolean>();
  let fillsSeen = 0;
  const coinsSeen = new Set<Pubkey>();
  let clockStart: number | null = null;
  let clockLast: number | null = null;
  const keepSlots = s.lookback + 10;

  const tapeFor = (mint: Pubkey): CurveTape => {
    let tape = tapes.get(mint);
    if (tape === undefined) {
      tape = { born: null, ticks: [], tries: 0, lastSold: -1e12 };
      tapes.set(mint, tape);
    }
    return tape;
  };

  /** One pass over the tape: does this curve show accelerating, broad-based buying? */
  const signal = (tape: CurveTape, now: number, curveSol: number): Signal => {
    if (curveSol < s.minCurveSol || curveSol > s.maxCurveSol) return { ok: false, net: 0 };
    if (tape.born === null || now - tape.born < s.minCurveAge) return { ok: false, net: 0 };
    const edge = now - s.lookback;
    const half = now - s.lookback / 2;
    let buySol = 0;
    let sellSol = 0;
    let buyTrades = 0;
    let netFirst = 0;
    let netSecond = 0;
    let openPrice = -1;
    let high = 0;
    let close = 0;
    const buyers = new Map<string, number>();
    for (const tick of tape.ticks) {
      if (tick.slot <= edge) {
        openPrice = tick.price;
        continue;
      }
      if (openPrice < 0) openPrice = tick.price;
      const signed = tick.buy ? tick.sol : -tick.sol;
      if (tick.slot <= half) netFirst += signed;
      else netSecond += signed;
      if (tick.buy) {
        buySol += tick.sol;
        buyTrades++;
        buyers.set(tick.user, (buyers.get(tick.user) ?? 0) + tick.sol);
      } else {
        sellSol += tick.sol;
      }
      if (tick.price > high) high = tick.price;
      close = tick.price;
    }
    if (buyTrades < s.minBuyTrades || buyers.size < s.minBuyers) return { ok: false, net: 0 };
    const net = buySol - sellSol;
    if (net < s.minNetInflow) return { ok: false, net };
    if (openPrice <= 0) return { ok: false, net };
    const climb = close / openPrice - 1;
    if (climb < s.minClimb || climb > s.maxClimb) return { ok: false, net };
    if (close < high * s.holdNearHigh) return { ok: false, net };
    if (netSecond <= 0 || netSecond < s.accelMin * Math.max(netFirst, 0)) return { ok: false, net };
    let whale = 0;
    for (const v of buyers.values()) if (v > whale) whale = v;
    if (whale > s.maxWhaleShare * buySol) return { ok: false, net };
    return { ok: true, net };
  };

  /** Net recorded SOL (buys minus sells) over the last `span` slots. */
  const recentFlow = (tape: CurveTape, now: number, span: number): number => {
    let net = 0;
    for (let i = tape.ticks.length - 1; i >= 0; i--) {
      const tick = tape.ticks[i]!;
      if (tick.slot <= now - span) break;
      net += tick.buy ? tick.sol : -tick.sol;
    }
    return net;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const dumped = new Set<Pubkey>();
      const touched = new Set<Pubkey>();

      for (const fill of batch.fills) {
        if (fill.status === 'filled' && !fill.client_id.startsWith('_')) {
          fillsSeen++;
          coinsSeen.add(fill.mint);
        }
      }
      for (const event of batch.events) {
        if (event.block_time !== null) {
          if (clockStart === null) clockStart = event.block_time;
          if (clockLast === null || event.block_time > clockLast) clockLast = event.block_time;
        }
        if (event.event === 'CreateEvent') {
          tapeFor(event.mint).born = event.slot;
        } else if (event.event === 'TradeEvent') {
          const tape = tapeFor(event.mint);
          const sol = Number(event.sol_amount) / LAMPORTS;
          tape.ticks.push({
            slot: event.slot,
            buy: event.is_buy,
            sol,
            user: event.user,
            price: Number(event.virtual_quote_reserves) / Number(event.virtual_token_reserves),
          });
          touched.add(event.mint);
          if (!event.is_buy && sol >= s.dumpSol) dumped.add(event.mint);
        }
      }
      for (const mint of touched) {
        const tape = tapes.get(mint)!;
        let drop = 0;
        while (drop < tape.ticks.length && tape.ticks[drop]!.slot <= now - keepSlots) drop++;
        if (drop > 0) tape.ticks.splice(0, drop);
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const busy = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        busy.set(po.order.mint, (busy.get(po.order.mint) ?? 0) + 1);
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const txSol = Number(state.txFeeLamports()) / LAMPORTS;

      // --- Exits first: cut losers, bank runners, leave dead flow. ---
      for (const [mint, runner] of runners) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!busy.has(mint)) {
            runners.delete(mint);
            const tape = tapeFor(mint);
            if (runner.everFilled) tape.lastSold = now;
            else tape.tries--;
          }
          continue;
        }
        runner.everFilled = true;
        if (curve === undefined || curve.complete) continue;
        const mark = marks.get(mint);
        const vq = mark ? Number(mark.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mark ? Number(mark.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - SELL_FEE) - txSol;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > runner.peak) runner.peak = value;
        runner.valueNow = value;
        let leave = runner.leaving;
        const tape = tapeFor(mint);
        if (!leave && value < cost * (1 - s.stopFrac)) leave = true;
        if (!leave && runner.peak >= cost * (1 + s.trailArmFrac) && value < runner.peak * (1 - s.trailFrac)) leave = true;
        if (!leave && recentFlow(tape, now, s.fadeLookback) < -s.fadeSol) leave = true;
        if (!leave && dumped.has(mint)) leave = true;
        if (!leave && now - runner.openedAt > s.maxHoldSlots && value < cost * (1 + s.keepIfUp)) leave = true;
        if (!leave) continue;
        runner.leaving = true;
        if (busy.has(mint)) {
          let sellOut = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'sell') sellOut = true;
          }
          if (sellOut) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // --- Probes: dump the whole probe as soon as its buy has landed. ---
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!busy.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || busy.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // --- Entries and pyramid adds. ---
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let openSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
      let runnerSlots = s.maxRunners - runners.size;
      let atRisk = 0;
      for (const [mint, runner] of runners) {
        const held = state.positions.get(mint);
        atRisk += Math.max(runner.spent, held === undefined ? 0 : Number(held.cost_lamports) / LAMPORTS);
      }
      for (const mint of touched) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (busy.has(mint) || probes.has(mint)) continue;
        const tape = tapes.get(mint)!;
        const runner = runners.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const curveSol = Number(curve.real_quote_reserves) / LAMPORTS;
        let size: number;
        if (runner === undefined) {
          if (openSlots <= 0 || runnerSlots <= 0) continue;
          if (tape.tries >= s.maxTries || now - tape.lastSold < s.rebuyWait) continue;
          if (!signal(tape, now, curveSol).ok) continue;
          size = Math.min(s.opener, s.stake);
        } else {
          // Add only into strength: price stepped up since the last buy, the position is
          // in profit, and there is still room under the stake.
          if (runner.leaving || !runner.everFilled || runner.spent >= s.stake - s.minOrder) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          if (price < runner.lastBuyPrice * (1 + s.addGap)) continue;
          if (runner.valueNow < (Number(pos.cost_lamports) / LAMPORTS) * (1 + s.addNeedsUp)) continue;
          if (curveSol > s.maxCurveSol) continue;
          size = Math.min(s.adder, s.stake - runner.spent);
        }
        const sizeCap = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(sizeCap, size, s.maxAtRisk - atRisk);
        if (amount > free - txSol) amount = free - txSol;
        if (amount < s.minOrder) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: s.buySlippage });
        free -= amount + txSol;
        atRisk += amount;
        if (runner === undefined) {
          runners.set(mint, {
            openedAt: now,
            peak: 0,
            spent: amount,
            leaving: false,
            everFilled: false,
            lastBuyPrice: price,
            valueNow: 0,
          });
          tape.tries++;
          openSlots--;
          runnerSlots--;
        } else {
          runner.spent += amount;
          runner.lastBuyPrice = price;
        }
      }

      // --- Guardrail pacing: open a probe when fills or coins lag the pace. ---
      if (probes.size < s.maxProbes && openSlots > 0 && clockStart !== null && clockLast !== null) {
        const pace = Math.min(1, (clockLast - clockStart) / s.paceWindow);
        const lagCoins = coinsSeen.size < Math.ceil(s.paceCoins * pace);
        const lagFills = fillsSeen < Math.ceil(s.paceFills * pace);
        if (lagCoins || lagFills) {
          const minReserve = (s.probeSize * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of touched) {
            if (orders.length >= cap || probes.size >= s.maxProbes) break;
            if (runners.has(mint) || probes.has(mint) || busy.has(mint) || state.positions.has(mint)) continue;
            if (lagCoins && !lagFills && coinsSeen.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minReserve * 1.5) continue;
            if (free < s.probeSize + 2 * txSol) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(s.probeSize * LAMPORTS)), max_slippage_bps: s.buySlippage });
            probes.set(mint, false);
            free -= s.probeSize + txSol;
          }
        }
      }
      return orders;
    },
  };
}

await runBot(buildBot(SETTINGS));
