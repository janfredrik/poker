import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { BUILT_IN_RULESETS } from '../../../shared/presets';
import type { SideBetView } from '../../../shared/types';
import { toDeviceClock } from '../lib/clock';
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
  it('shows live auto-odds risk/reward and submits custom response window + max takers', async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    render(<SideBetsTab view={tourneyView()} run={run} />);

    expect(screen.queryByLabelText('Maks motparter')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ny utfordring' }));
    fireEvent.change(screen.getByLabelText('Maks motparter'), { target: { value: '3' } });
    const risk = screen.getByText(/Risiko:/);
    expect(risk.textContent).toMatch(/Risiko:\s*300\skr/);
    expect(risk.textContent).toMatch(/Mulig gevinst:\s*\+900\skr/);
    expect(risk.textContent).toMatch(/Motpart legger 300\skr/);

    fireEvent.click(screen.getByRole('button', { name: '2 min' }));
    fireEvent.click(screen.getByRole('button', { name: 'Legg ut' }));

    expect(run).toHaveBeenCalledWith('sidebet:create', {
      kind: 'winner',
      targetId: 'p1',
      otherId: null,
      handsLimit: null,
      flopProp: null,
      autoOdds: true,
      amount: 100,
      maxTakers: 3,
      windowSeconds: 120,
    });
  });

  it('enforces 10–1000 stake bounds and lets creator toggle 1:1 odds', () => {
    const run = vi.fn().mockResolvedValue(undefined);
    render(<SideBetsTab view={tourneyView()} run={run} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ny utfordring' }));

    const input = screen.getByLabelText('Innsats i kr');
    const submit = screen.getByRole('button', { name: 'Legg ut' }) as HTMLButtonElement;

    fireEvent.change(input, { target: { value: '5' } });
    expect(submit.disabled).toBe(true);
    expect(screen.getByText(/Innsats må være mellom 10 og 1 000 kr/)).toBeTruthy();

    fireEvent.change(input, { target: { value: '1500' } });
    expect(submit.disabled).toBe(true);

    fireEvent.change(input, { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: '1:1' }));
    fireEvent.click(submit);
    expect(run).toHaveBeenCalledWith('sidebet:create', expect.objectContaining({ autoOdds: false, amount: 100 }));
  });

  it('shows taker stake and odds in SideBetToast for asymmetric auto-odds bets', () => {
    const run = vi.fn().mockResolvedValue(undefined);
    const v = tourneyView({ sideBets: [openBet({ amount: 100, takerAmount: 300, odds: 4 })] });
    render(<SideBetToast view={v} run={run} myTurn={false} />);

    expect(screen.getByText(/Du legger 300 for å vinne 100 kr \(4\.0x\)/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Vedde imot · 300 kr/ })).toBeTruthy();
  });

  it('folds taken and settled bets away below the open ones', () => {
    const taken = { takers: [{ playerId: 'p3', name: 'Ola' }] };
    render(<SideBetsTab run={vi.fn()} view={tourneyView({ sideBets: [
      openBet({ id: 'a' }),
      openBet({ id: 'b', status: 'locked', ...taken }),
      openBet({ id: 'c', status: 'settled', creatorWon: true, ...taken }),
    ] })} />);
    const folds = ['Inngåtte · 1', 'Avgjorte · 1'].map((t) => screen.getByText(t).closest('details')!);
    expect(folds.map((d) => [d.open, d.querySelectorAll('.sb-item').length])).toEqual([[false, 1], [false, 1]]);
    expect(document.querySelectorAll('.sb-item')).toHaveLength(3);
  });

  it('offers flop props in cash games', () => {
    const cashRules = structuredClone(BUILT_IN_RULESETS.find((r) => r.levelMinutes === 0)!);
    const run = vi.fn().mockResolvedValue(undefined);
    render(<SideBetsTab view={tourneyView({ settings: { name: 'Cash', maxSeats: 9, requireApproval: false, rules: cashRules } })} run={run} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ny utfordring' }));
    expect(screen.getByLabelText('Flopp-hendelse')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Legg ut' }));
    expect(run).toHaveBeenCalledWith('sidebet:create', expect.objectContaining({ kind: 'flop_prop', flopProp: 'pair', autoOdds: true }));
  });

  it('shows SideBetToast for incoming open challenge and handles take / ignore', () => {
    const run = vi.fn().mockResolvedValue(undefined);
    const v = tourneyView({ sideBets: [openBet()] });
    render(<SideBetToast view={v} run={run} myTurn={false} />);

    expect(screen.getByText('Mari utfordrer')).toBeTruthy();
    expect(screen.getByText('Mari vinner turneringen')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Vedde imot · 100 kr/ }));
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Bekreft · 100 kr/ }), { detail: 2 });
    expect(run).not.toHaveBeenCalled(); // a double-click does not confirm
    fireEvent.click(screen.getByRole('button', { name: /Bekreft · 100 kr/ }));
    expect(run).toHaveBeenCalledWith('sidebet:take', 'sb-1');

    fireEvent.click(screen.getByRole('button', { name: 'Ignorer' }));
    expect(run).toHaveBeenCalledWith('sidebet:decline', 'sb-1');
  });

  it('shrinks the toast on your turn and announces the challenge without the countdown', () => {
    const v = tourneyView({ sideBets: [openBet()] });
    render(<SideBetToast view={v} run={vi.fn()} myTurn />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(/^Mari utfordrer: Mari vinner turneringen, 100\skr$/);
  });

  it('drops the ignore button once ignored, but still lets you take the bet', () => {
    const v = tourneyView({ sideBets: [openBet({ declinedIds: ['p1'] })] });
    render(<SideBetsTab view={v} run={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Ignorer' })).toBeNull();
    expect(screen.getByText('Ignorert')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Vedde imot/ })).toBeTruthy();
  });

  it('tells you once when a bet you are in is decided, but not about old or unrelated bets', () => {
    const mine = openBet({ status: 'locked', takers: [{ playerId: 'p1', name: 'Jani' }] });
    const other = openBet({ id: 'sb-2', status: 'locked', takers: [{ playerId: 'p3', name: 'Ola' }] });
    const old = { ...mine, id: 'sb-0', status: 'settled' as const, creatorWon: true };
    const props = { run: vi.fn(), myTurn: false };
    const { rerender } = render(<SideBetToast view={tourneyView({ sideBets: [old, mine, other] })} {...props} />);
    expect(screen.queryByText('Sidebet avgjort')).toBeNull();
    const done = { status: 'settled' as const, creatorWon: false };
    rerender(<SideBetToast view={tourneyView({ sideBets: [old, { ...mine, ...done }, { ...other, ...done }] })} {...props} />);
    expect(screen.getByText('Sidebet avgjort')).toBeTruthy();
    expect(screen.getAllByText('Du vant +100 kr')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByText('Sidebet avgjort')).toBeNull();
  });

  it('tells the creator when someone takes the bet, and keeps it until after their turn', () => {
    vi.useFakeTimers();
    try {
      const mine = openBet({ creatorId: 'p1', creatorName: 'Jani' });
      const taken = tourneyView({ sideBets: [{ ...mine, takers: [{ playerId: 'p3', name: 'Ola' }] }] });
      const { rerender } = render(<SideBetToast view={tourneyView({ sideBets: [mine] })} run={vi.fn()} myTurn />);
      rerender(<SideBetToast view={taken} run={vi.fn()} myTurn />);
      act(() => { vi.advanceTimersByTime(20_000); });
      expect(screen.queryByText('Sidebet godtatt')).toBeNull(); // one line only on your turn
      rerender(<SideBetToast view={taken} run={vi.fn()} myTurn={false} />);
      expect(screen.getByText('Sidebet godtatt')).toBeTruthy();
      expect(screen.getByText('Ola vedder imot · 100 kr')).toBeTruthy();
      act(() => { vi.advanceTimersByTime(8_000); });
      expect(screen.queryByText('Sidebet godtatt')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('brings the offer back after your turn', () => {
    const v = tourneyView({ sideBets: [openBet()] });
    const { rerender } = render(<SideBetToast view={v} run={vi.fn()} myTurn />);
    expect(screen.queryByRole('button', { name: /Vedde imot/ })).toBeNull();
    rerender(<SideBetToast view={v} run={vi.fn()} myTurn={false} />);
    expect(screen.getByRole('button', { name: /Vedde imot/ })).toBeTruthy();
  });

  it('marks the host-only removal apart from withdrawing your own bet', () => {
    const v = tourneyView({ you: { isHost: true }, sideBets: [openBet(), openBet({ id: 'sb-2', creatorId: 'p1' })] });
    render(<SideBetsTab view={v} run={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Fjern (vert)' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Trekk tilbake' })).toHaveLength(1);
  });

  it('keeps the time left when the device clock is wrong', () => {
    const base = tourneyView({ sideBets: [openBet({ expiresAt: 1_030_000 })] });
    const v = toDeviceClock({ ...base, clock: { ...base.clock, at: 1_000_000 }, hand: { ...base.hand!, turnEndsAt: 1_010_000 } }, 5_000_000);
    expect(v.sideBets[0].expiresAt).toBe(5_030_000);
    expect(v.hand!.turnEndsAt).toBe(5_010_000);
    expect(v.clock.at).toBe(5_000_000);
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
