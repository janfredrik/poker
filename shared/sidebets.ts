import type { FlopProp, SideBetKind, SideBetView } from './types';

export const SIDEBET_MIN_AMOUNT = 10;
export const SIDEBET_MAX_AMOUNT = 1000;
export const SIDEBET_MIN_PROB = 0.1;  // caps decimal odds at 10.0x (not flop bets, whose probability is exact)
export const SIDEBET_MAX_PROB = 0.85; // floors decimal odds at ~1.18x

export const TOURNAMENT_ONLY_KINDS: ReadonlySet<SideBetKind> = new Set([
  'winner',
  'next_out',
  'last_longer',
  'hands_to_out',
  'next_rebuy',
  'bounty',
]);

export const FLOP_PROP_LABELS: Record<FlopProp, string> = {
  pair: 'Par på neste flopp',
  ace: 'Minst ett ess på neste flopp',
  monochrome: 'Tre kort i samme sort på neste flopp',
  red: 'Flest røde kort på neste flopp',
};

/** Exact combinatorial probability on a random 3-card flop from a 52-card deck. */
export const FLOP_PROP_PROB: Record<FlopProp, number> = {
  pair: 1 - (52 * 48 * 44) / (52 * 51 * 50),        // ~17.65% (~5.7x)
  ace: 1 - (48 * 47 * 46) / (52 * 51 * 50),         // ~21.74% (~4.6x)
  monochrome: (52 * 12 * 11) / (52 * 51 * 50),      // ~5.18% (~19.3x)
  red: 0.5,                                         // 50.0% (2.0x)
};

export interface SideBetOddsContext {
  alive: { id: string; stack: number }[];
  bb: number;
}

export interface SideBetOddsInput {
  kind: SideBetKind;
  targetId?: string;
  otherId?: string | null;
  handsLimit?: number | null;
  flopProp?: FlopProp | null;
}

/** Public-information probability estimate (0..1) that the creator wins the bet. */
export function estimateSideBetProbability(input: SideBetOddsInput, ctx: SideBetOddsContext): number {
  const { alive, bb } = ctx;
  const n = alive.length;
  const safeBb = Math.max(bb, 1);

  switch (input.kind) {
    case 'flop_prop': {
      const prop = input.flopProp ?? 'pair';
      return FLOP_PROP_PROB[prop] ?? 0.5;
    }
    case 'winner': {
      if (n <= 1) return 0.5;
      const target = alive.find((p) => p.id === input.targetId);
      const total = alive.reduce((s, p) => s + Math.max(0, p.stack), 0);
      if (!target || total <= 0) return 1 / n;
      const chipShare = Math.max(0, target.stack) / total;
      const equalShare = 1 / n;
      const avgBb = total / n / safeBb;
      const blend = Math.min(0.25, avgBb / 200);
      return (1 - blend) * chipShare + blend * equalShare;
    }
    case 'last_longer': {
      const a = alive.find((p) => p.id === input.targetId);
      const b = alive.find((p) => p.id === input.otherId);
      if (!a || !b) return 0.5;
      const sum = Math.max(0, a.stack) + Math.max(0, b.stack);
      return sum > 0 ? Math.max(0, a.stack) / sum : 0.5;
    }
    case 'next_out':
    case 'next_rebuy': {
      if (n <= 1) return 0.5;
      const weights = alive.map((p) => ({ id: p.id, w: 1 / Math.max(p.stack, safeBb) }));
      const totalW = weights.reduce((s, x) => s + x.w, 0);
      const mine = weights.find((x) => x.id === input.targetId)?.w ?? 0;
      return totalW > 0 && mine > 0 ? mine / totalW : 1 / n;
    }
    case 'bounty': {
      if (n <= 1) return 0.5;
      const target = alive.find((p) => p.id === input.targetId);
      const total = alive.reduce((s, p) => s + Math.max(0, p.stack), 0);
      if (!target || total <= 0) return 1 / n;
      const chipShare = Math.max(0, target.stack) / total;
      return 0.85 * chipShare + 0.15 * (1 / n);
    }
    case 'hands_to_out': {
      const limit = Math.max(1, Math.min(50, Math.round(input.handsLimit ?? 10)));
      if (n <= 1) return 0.5;
      const lambda = alive.reduce(
        (s, p) => s + Math.min(0.15, 0.55 / Math.max(p.stack / safeBb, 3)),
        0,
      ) * 0.5;
      const perHand = Math.min(0.5, Math.max(0.005, lambda));
      return 1 - Math.pow(1 - perHand, limit);
    }
  }
}

/** Compute taker stake and decimal odds from creator stake and auto-odds flag. */
export function computeSideBetTerms(
  amount: number,
  autoOdds: boolean,
  input: SideBetOddsInput,
  ctx: SideBetOddsContext,
): { takerAmount: number; odds: number; probability: number } {
  const rawProb = estimateSideBetProbability(input, ctx);
  const probability = input.kind === 'flop_prop' ? rawProb : Math.min(SIDEBET_MAX_PROB, Math.max(SIDEBET_MIN_PROB, rawProb));
  if (!autoOdds) {
    return { takerAmount: amount, odds: 2, probability };
  }
  const rawTaker = amount * (1 / probability - 1);
  const rounded = rawTaker >= 50 ? Math.round(rawTaker / 5) * 5 : Math.round(rawTaker);
  const takerAmount = Math.max(1, Math.min(100_000, rounded));
  const odds = Math.round(((amount + takerAmount) / amount) * 10) / 10;
  return { takerAmount, odds, probability };
}

/** Effective taker stake (backwards-compatible with older 1:1 bets). */
export function takerStakeOf(bet: Pick<SideBetView, 'amount' | 'takerAmount'>): number {
  return bet.takerAmount ?? bet.amount;
}

/** Format decimal odds cleanly (e.g. "3.2x", "1:1" when even). */
export function formatOdds(bet: Pick<SideBetView, 'amount' | 'takerAmount' | 'odds'>): string {
  const taker = takerStakeOf(bet);
  if (taker === bet.amount) return '1:1';
  const odds = bet.odds ?? Math.round(((bet.amount + taker) / bet.amount) * 10) / 10;
  return `${odds.toFixed(1)}x`;
}

/** Short Norwegian description of what the creator is betting on. */
export function describeSideBet(bet: {
  kind: SideBetKind;
  targetName: string;
  otherName: string | null;
  handsLimit?: number | null;
  flopProp?: FlopProp | null;
}): string {
  switch (bet.kind) {
    case 'winner':
      return `${bet.targetName} vinner turneringen`;
    case 'next_out':
      return `${bet.targetName} ryker ut neste`;
    case 'last_longer':
      return `${bet.targetName} holder lenger enn ${bet.otherName ?? 'motstanderen'}`;
    case 'hands_to_out':
      return `Noen blir slått ut innen ${bet.handsLimit ?? 10} hender`;
    case 'next_rebuy':
      return `${bet.targetName} tar neste rebuy`;
    case 'bounty':
      return `${bet.targetName} slår ut neste spiller`;
    case 'flop_prop':
      return FLOP_PROP_LABELS[bet.flopProp ?? 'pair'];
  }
}

/** Net currency won/lost per player across all settled side bets. Always sums to 0. */
export function sideBetNets(
  bets: Pick<SideBetView, 'status' | 'creatorId' | 'amount' | 'takerAmount' | 'takers' | 'creatorWon'>[],
): Record<string, number> {
  const net: Record<string, number> = {};
  for (const b of bets) {
    if (b.status !== 'settled' || b.creatorWon == null || b.takers.length === 0) continue;
    const takerStake = takerStakeOf(b);
    if (b.creatorWon) {
      net[b.creatorId] = (net[b.creatorId] ?? 0) + takerStake * b.takers.length;
      for (const t of b.takers) net[t.playerId] = (net[t.playerId] ?? 0) - takerStake;
    } else {
      net[b.creatorId] = (net[b.creatorId] ?? 0) - b.amount * b.takers.length;
      for (const t of b.takers) net[t.playerId] = (net[t.playerId] ?? 0) + b.amount;
    }
  }
  return net;
}

/** Whether a given player is allowed to take (bet against) this side bet. */
export function canTakeSideBet(bet: SideBetView, playerId: string | null): boolean {
  if (!playerId || bet.status !== 'open') return false;
  if (bet.creatorId === playerId) return false;
  if (bet.takers.length >= bet.maxTakers) return false;
  if (bet.takers.some((t) => t.playerId === playerId)) return false;
  if (bet.kind === 'winner' && bet.targetId === playerId) return false;
  if (bet.kind === 'last_longer' && bet.targetId === playerId) return false;
  if (bet.kind === 'bounty' && bet.targetId === playerId) return false;
  return true;
}
