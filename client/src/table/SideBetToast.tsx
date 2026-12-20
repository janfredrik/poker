import { useEffect, useRef, useState } from 'react';
import type { SideBetStatus, TableView } from '../../../shared/types';
import { formatChips } from '../../../shared/presets';
import { canTakeSideBet, describeSideBet, sideBetNets } from '../../../shared/sidebets';
import { useNow } from '../lib/media';
import { SideBetTake } from './SideBetTake';
import { sideBetOutcome } from './SideBetsTab';

interface Props {
  view: TableView;
  run: (event: string, payload?: unknown) => Promise<unknown>;
  myTurn: boolean;
}

const RESULT_MS = 8000;

/** Your own bets that were decided in the last few seconds. */
function useFreshResults(view: TableView) {
  const meId = view.you.playerId;
  const before = useRef<Map<string, SideBetStatus> | null>(null);
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    const prev = before.current;
    before.current = new Map(view.sideBets.map((b) => [b.id, b.status]));
    if (!prev || !meId) return; // bets decided before you arrived are not news
    const fresh = view.sideBets.filter((b) => {
      const was = prev.get(b.id);
      return (was === 'open' || was === 'locked') && (b.status === 'settled' || b.status === 'void')
        && b.takers.length > 0 && (b.creatorId === meId || b.takers.some((t) => t.playerId === meId));
    });
    if (fresh.length) setIds((old) => [...old, ...fresh.map((b) => b.id)]);
  }, [view.sideBets, meId]);
  useEffect(() => {
    if (!ids.length) return;
    const t = setTimeout(() => setIds([]), RESULT_MS);
    return () => clearTimeout(t);
  }, [ids]);
  return { results: view.sideBets.filter((b) => ids.includes(b.id)), clear: () => setIds([]) };
}

export function SideBetToast({ view, run, myTurn }: Props) {
  const meId = view.you.playerId;
  const cur = view.settings.rules.payout.currency || 'kr';
  const { results, clear } = useFreshResults(view);
  const candidates = view.sideBets.filter(
    (b) => canTakeSideBet(b, meId) && (!meId || !b.declinedIds.includes(meId)),
  );
  const now = useNow(candidates.length > 0, 250);
  const active = candidates.filter((b) => b.expiresAt > now);
  const bet = active[0];
  const outcomes = results.map((b) => ({ id: b.id, claim: describeSideBet(b), ...sideBetOutcome(b, meId, cur)! }));
  // Always mounted, and without the countdown, so screen readers hear each message once.
  const announcement = (
    <p className="sr-only" role="status">
      {outcomes.length ? outcomes.map((o) => `${o.claim}: ${o.text}`).join('. ') : bet && `${bet.creatorName} utfordrer: ${describeSideBet(bet)}, ${formatChips(bet.amount)} ${cur}`}
    </p>
  );
  if (outcomes.length) {
    const net = sideBetNets(results)[meId!] ?? 0;
    return (
      <>
        {announcement}
        {myTurn ? (
          <p className="sb-toast sb-toast--mini" aria-hidden="true">
            {outcomes.length === 1 ? `Sidebet · ${outcomes[0].text}` : `Sidebets · ${net > 0 ? '+' : net < 0 ? '−' : ''}${formatChips(Math.abs(net))} ${cur}`}
          </p>
        ) : (
          <aside className="sb-toast" aria-label="Sidebet avgjort">
            <div className="sb-head">
              <span className="sb-toast__who">{outcomes.length > 1 ? 'Sidebets avgjort' : 'Sidebet avgjort'}</span>
              <button className="btn btn--fold btn--sm" onClick={clear}>OK</button>
            </div>
            {outcomes.map((o) => (
              <div key={o.id}>
                <p className="sb-toast__sub">{o.claim}</p>
                <p className={`sb-toast__result ${o.tone}`}>{o.text}</p>
              </div>
            ))}
          </aside>
        )}
      </>
    );
  }
  if (!bet) return announcement;
  if (myTurn) {
    return (
      <>
        {announcement}
        <p className="sb-toast sb-toast--mini" aria-hidden="true">
          Sidebet · {formatChips(bet.amount)} {cur}{active.length > 1 ? ` · +${active.length - 1}` : ''}
        </p>
      </>
    );
  }

  const leftMs = Math.max(0, bet.expiresAt - now);
  const frac = bet.windowMs > 0 ? Math.min(1, leftMs / bet.windowMs) : 0;
  const secs = Math.max(1, Math.ceil(leftMs / 1000));

  return (
    <>
      {announcement}
      <aside className="sb-toast" aria-label="Nytt sidebet-forslag">
        <div className="sb-toast__top">
          <span className="sb-toast__who">{bet.creatorName} utfordrer</span>
          <span className="sb-toast__time">
            {secs} s{active.length > 1 ? ` · +${active.length - 1}` : ''}
          </span>
        </div>
        <p className="sb-toast__claim">{describeSideBet(bet)}</p>
        <p className="sb-toast__sub">
          {formatChips(bet.amount)} {cur} (1:1){bet.maxTakers > 1 ? ` · ${bet.takers.length}/${bet.maxTakers} tatt` : ''}
        </p>
        <span className="sb-bar" aria-hidden="true">
          <span style={{ transform: `scaleX(${frac})` }} />
        </span>
        <div className="sb-toast__actions">
          <SideBetTake key={bet.id} price={`${formatChips(bet.amount)} ${cur}`} onTake={() => void run('sidebet:take', bet.id)} />
          <button className="btn btn--fold btn--sm" onClick={() => void run('sidebet:decline', bet.id)}>
            Ignorer
          </button>
        </div>
      </aside>
    </>
  );
}
