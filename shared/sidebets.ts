import type { SideBetKind, SideBetView } from './types';

/** Short Norwegian description of what the creator is betting on. */
export function describeSideBet(bet: { kind: SideBetKind; targetName: string; otherName: string | null }): string {
  switch (bet.kind) {
    case 'winner':
      return `${bet.targetName} vinner turneringen`;
    case 'next_out':
      return `${bet.targetName} ryker ut neste`;
    case 'last_longer':
      return `${bet.targetName} holder lenger enn ${bet.otherName ?? 'motstanderen'}`;
  }
}

/** Net currency won/lost per player across all settled side bets. Always sums to 0. */
export function sideBetNets(bets: Pick<SideBetView, 'status' | 'creatorId' | 'amount' | 'takers' | 'creatorWon'>[]): Record<string, number> {
  const net: Record<string, number> = {};
  for (const b of bets) {
    if (b.status !== 'settled' || b.creatorWon == null || b.takers.length === 0) continue;
    const sign = b.creatorWon ? 1 : -1;
    net[b.creatorId] = (net[b.creatorId] ?? 0) + sign * b.amount * b.takers.length;
    for (const t of b.takers) {
      net[t.playerId] = (net[t.playerId] ?? 0) - sign * b.amount;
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
  return true;
}
