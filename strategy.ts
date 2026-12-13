// Birth sniper with a rug filter and value-based exits, for agent-fun/replay/v2
// (pump.fun bonding curves).
//
// Every coin is watched from its CreateEvent. In its first slots the bot reads the
// opening tape: how many distinct non-creator wallets bought in with the launch, whether
// the creator has sold, how much others have sold versus bought, and how much real SOL
// the curve holds. It buys only launches whose tape looks like genuine early interest
// rather than a creator bundle waiting to dump, then exits on value: take profit fast,
// cut losers, trail the winners, never hold past a few seconds, and leave at once when
// the creator sells while held.
//
// A pure function of the hello message and the batches it is fed: no clock, no
// randomness, no I/O, no network. Deterministic by construction.

import {
  BPS,
  type Batch,
  type BotState,
  type OrderInput,
  type Pubkey,
} from './vendor/makefun-bot.ts';

/** Tunable knobs, all in one place so a graded variant is a small edit. */
export const PARAMS = {
  /** Oldest age (slots since create) at which a first buy may still be decided. */
  maxAgeSlots: 10,
  /** Lamports to aim for per coin (each reply is still capped at 1% of real SOL). */
  stakeLamports: 50_000_000,
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: 10_000_000,
  /** Real SOL reserve window at decision time (lamports). */
  minRealSolLamports: 1_000_000_000,
  /** Distinct non-creator buyers seen before entry: exactly this many. */
  exactBuyers: 4,
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: 5_000,
  /** Slippage allowed on buys (bps). */
  buySlippageBps: 10_000,
  /** Exit when the position is worth this much over its cost (bps). */
  takeProfitBps: 2_500,
  /** Exit when it is worth this much under its cost (bps). */
  stopLossBps: 800,
  /** Trailing stop: once up at least this much, exit on a fall of trailDropBps from the best value. */
  trailArmBps: 1_500,
  trailDropBps: 1_000,
  /** Exit after holding this many slots. */
  maxHoldSlots: 10,
  /** Exit when the creator sells while held. */
  exitOnDevSell: true,
} as const;

export type Params = typeof PARAMS;

interface Tape {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Distinct non-creator wallets that bought before entry. */
  buyers: Set<Pubkey>;
  boughtLamports: bigint;
  soldByOthersLamports: bigint;
  devSold: boolean;
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
}

interface Held {
  openedSlot: number;
  /** Tx fees paid on this position so far (buy fills + sell fills). */
  txPaidLamports: bigint;
  /** Best net value seen (sell proceeds after curve fees, minus one tx fee). */
  bestValueLamports: bigint;
  /** Whether the creator had already sold when the position opened. */
  devSoldAtOpen: boolean;
}

/** Curve fees on a sale: protocol 95 bps + creator 30 bps, rounded up. */
const CURVE_FEE_BPS = 125n;

/** What selling `tokens` against (vq, vt) would pay after curve fees. */
function sellProceeds(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

export function createStrategy(params: Params = PARAMS): Strategy {
  const P = params;
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell already in flight. */
  const selling = new Set<Pubkey>();

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        tapes.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          buyers: new Set(),
          boughtLamports: 0n,
          soldByOthersLamports: 0n,
          devSold: false,
          done: false,
        });
      } else if (e.event === 'TradeEvent') {
        const t = tapes.get(e.mint);
        if (t === undefined) continue;
        const sol = BigInt(e.sol_amount);
        const isDev = e.user === t.creator;
        if (e.is_buy) {
          t.boughtLamports += sol;
          if (!isDev) t.buyers.add(e.user);
        } else if (isDev) {
          t.devSold = true;
        } else {
          t.soldByOthersLamports += sol;
        }
      } else {
        const t = tapes.get(e.mint);
        if (t !== undefined) t.done = true;
      }
    }
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === 'buy') return true;
    }
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === 'sell') return true;
    }
    return false;
  }

  return {
    onBatch(state, batch) {
      readEvents(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const txFee = state.txFeeLamports();

      // Track fills: new positions, tx fees paid, sells in flight.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) {
          h.txPaidLamports += BigInt(f.tx_fee_lamports);
        }
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          held.set(f.mint, {
            openedSlot: f.slot,
            txPaidLamports: BigInt(f.tx_fee_lamports),
            bestValueLamports: 0n,
            devSoldAtOpen: tapes.get(f.mint)?.devSold ?? false,
          });
        }
      }
      for (const mint of [...selling]) {
        if (!hasPendingSell(state, mint)) selling.delete(mint);
      }
      // Drop bookkeeping for positions that are gone with nothing pending.
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) {
          held.delete(mint);
        }
      }

      // --- Exits first. ---
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined) continue;
        let h = held.get(mint);
        if (h === undefined) {
          h = {
            openedSlot: state.slot,
            txPaidLamports: txFee,
            bestValueLamports: 0n,
            devSoldAtOpen: tapes.get(mint)?.devSold ?? false,
          };
          held.set(mint, h);
        }
        const value =
          sellProceeds(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves) - txFee;
        const basis = pos.cost_lamports + h.txPaidLamports;
        if (value > h.bestValueLamports) h.bestValueLamports = value;

        let exit = false;
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + BigInt(P.takeProfitBps))) exit = true;
          if (value * BPS <= basis * (BPS - BigInt(P.stopLossBps))) exit = true;
          if (
            h.bestValueLamports * BPS >= basis * (BPS + BigInt(P.trailArmBps)) &&
            value * BPS <= h.bestValueLamports * (BPS - BigInt(P.trailDropBps))
          ) {
            exit = true;
          }
        }
        if (state.slot - h.openedSlot >= P.maxHoldSlots) exit = true;
        const t = tapes.get(mint);
        if (t !== undefined && P.exitOnDevSell && t.devSold && !h.devSoldAtOpen) exit = true;
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (t !== undefined) t.done = true;
      }

      // --- Entries. ---
      let free = state.freeCashLamports() - txFee * BigInt(orders.length);
      let open = state.committedPositionCount();
      const stake = BigInt(P.stakeLamports);
      const minBuy = BigInt(P.minBuyLamports);
      for (const t of tapes.values()) {
        if (orders.length >= cap) break;
        if (t.done) continue;
        const age = state.slot - t.createSlot;
        if (age > P.maxAgeSlots) {
          t.done = true;
          continue;
        }
        if (open >= state.hello.caps.max_open_positions) continue;
        if (state.positions.has(t.mint) || hasPendingBuy(state, t.mint)) continue;
        const curve = state.curves.get(t.mint);
        if (curve === undefined || curve.complete) continue;
        // Rug filter: clean opening tape only.
        if (t.devSold) {
          t.done = true;
          continue;
        }
        if (curve.real_quote_reserves < BigInt(P.minRealSolLamports)) continue;
        if (t.buyers.size !== P.exactBuyers) continue;
        if (t.boughtLamports > 0n && t.soldByOthersLamports * BPS > t.boughtLamports * BigInt(P.maxSellRatioBps)) {
          continue;
        }
        const maxBuy = state.maxBuyLamports(t.mint);
        const amount = stake < maxBuy ? stake : maxBuy;
        if (amount < minBuy) continue;
        if (free < amount + txFee) continue;
        orders.push({ side: 'buy', mint: t.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
        free -= amount + txFee;
        open += 1;
      }
      return orders;
    },
  };
}
