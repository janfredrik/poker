import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { BUILT_IN_RULESETS } from '../../../shared/presets';
import type { SideBetView } from '../../../shared/types';
import { formatResults } from '../lib/results';
import { SideBetsTab } from './SideBetsTab';
import { SideBetToast } from './SideBetToast';
import { player, view } from '../test/fixtures';

function tourneyView(over: Parameters<typeof view>[0] = {}) {
  const rules = structuredClone(BUILT_IN_RULESETS.find((r) => r.id === 'friday-300') ?? BUILT_IN_RULESETS[0]);
  return view({
    settings: { name: 'Fredagspoker', maxSeats: 9, requireApproval: false, rules },
    players: [
      player({ id: 'p1', name: 'Jani', seat: 1, stack: 5000 }),
      player({ id: 'p2', name: 'Mari', seat: 2, stack: 5000 }),
      player({ id: 'p3', name: 'Ola', seat: 3, stack: 5000 }),
      player({ id: 'p4', name: 'Kari', seat: 4, stack: 5000 }),
    ],
    ...over,
  });
}

function openBet(over: Partial<SideBetView> = {}): SideBetView {
  return {
    id: 'sb-1',
    kind: 'winner',
    creatorId: 'p2',
    creatorName: 'Mari',
    targetId: 'p2',
    targetName: 'Mari',
    otherId: null,
    otherName: null,
    amount: 100,
    maxTakers: 2,
    takers: [],
    declinedIds: [],
    status: 'open',
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    windowMs: 60_000,
    creatorWon: null,
    reason: null,
    ...over,
  };
}

describe('SideBetsTab', () => {
  it('shows live max risk and submits custom response window + max takers', async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    render(<SideBetsTab view={tourneyView()} run={run} />);

    fireEvent.change(screen.getByLabelText('Maks motparter'), { target: { value: '3' } });
    expect(screen.getByText(/Maks risiko:/)).toBeTruthy();
    expect(screen.getByText(/300 kr/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '2 min' }));
    fireEvent.click(screen.getByRole('button', { name: 'Legg ut' }));

    expect(run).toHaveBeenCalledWith('sidebet:create', {
      kind: 'winner',
      targetId: 'p1',
      otherId: null,
      amount: 100,
      maxTakers: 3,
      windowSeconds: 120,
    });
  });

  it('shows SideBetToast for incoming open challenge and handles take / ignore', () => {
    const run = vi.fn().mockResolvedValue(undefined);
    const v = tourneyView({ sideBets: [openBet()] });
    render(<SideBetToast view={v} run={run} myTurn={false} />);

    expect(screen.getByText('Mari utfordrer')).toBeTruthy();
    expect(screen.getByText('Mari vinner turneringen')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Vedde imot · 100 kr/ }));
    expect(run).toHaveBeenCalledWith('sidebet:take', 'sb-1');

    fireEvent.click(screen.getByRole('button', { name: 'Ignorer' }));
    expect(run).toHaveBeenCalledWith('sidebet:decline', 'sb-1');
  });

  it('combines tournament results and settled side bets in formatResults', () => {
    const v = tourneyView({
      status: 'finished',
      players: [
        player({ id: 'p1', name: 'Jani', seat: 1, stack: 10000, place: 1 }),
        player({ id: 'p2', name: 'Mari', seat: 2, stack: 0, place: 2 }),
      ],
      results: {
        currency: 'kr',
        entries: 2,
        rebuys: 0,
        addOns: 0,
        pool: 600,
        paid: { p1: 300, p2: 300 },
        places: [
          { place: 1, playerId: 'p1', name: 'Jani', prize: 600 },
          { place: 2, playerId: 'p2', name: 'Mari', prize: 0 },
        ],
      },
      sideBets: [
        openBet({
          status: 'settled',
          creatorId: 'p1',
          creatorName: 'Jani',
          targetId: 'p1',
          targetName: 'Jani',
          amount: 100,
          takers: [{ playerId: 'p2', name: 'Mari' }],
          creatorWon: true,
          reason: 'Jani vant turneringen',
        }),
      ],
    });
    const text = formatResults(v);
    expect(text).toContain('sidebets +100 kr');
    expect(text).toContain('Mari betaler meg (Jani) 400 kr');
  });
});
