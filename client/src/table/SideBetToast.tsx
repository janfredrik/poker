import { useEffect, useRef, useState } from 'react';
import type { SideBetView, TableView } from '../../../shared/types';
import { formatChips } from '../../../shared/presets';
import { canTakeSideBet, describeSideBet, formatOdds, sideBetNets, takerStakeOf } from '../../../shared/sidebets';
import { useNow } from '../lib/media';
import { SideBetTake } from './SideBetTake';
import { sideBetOutcome } from './SideBetsTab';

interface Props {
  view: TableView;
  run: (event: string, payload?: unknown) => Promise<unknown>;
  myTurn: boolean;
}

const NEWS_MS = 8000;

/** A bet of yours that was decided, or (with takerId) that someone just took. */
interface News { id: string; takerId?: string }

/** What happened to your own bets in the last few seconds. Waits while it is your turn, when only one line is shown. */
function useFreshNews(view: TableView, myTurn: boolean) {
  const meId = view.you.playerId;
  const before = useRef<Map<string, SideBetView> | null>(null);
  const [news, setNews] = useState<News[]>([]);
  useEffect(() => {
    const prev = before.current;
    before.current = new Map(view.sideBets.map((b) => [b.id, b]));
    if (!prev || !meId) return; // what happened before you arrived is not news
    const fresh = view.sideBets.flatMap((b): News[] => {
      const was = prev.get(b.id);
      if (!was) return [];
      const taken = b.creatorId === meId
        ? b.takers.filter((t) => !was.takers.some((w) => w.playerId === t.playerId)).map((t) => ({ id: b.id, takerId: t.playerId }))
        : [];
      const decided = (was.status === 'open' || was.status === 'locked') && (b.status === 'settled' || b.status === 'void')
        && b.takers.length > 0 && (b.creatorId === meId || b.takers.some((t) => t.playerId === meId));
      return decided ? [...taken, { id: b.id }] : taken;
    });
    if (fresh.length) setNews((old) => [...old, ...fresh]);
  }, [view.sideBets, meId]);
  useEffect(() => {
    if (!news.length || myTurn) return;
    const t = setTimeout(() => setNews([]), NEWS_MS);
    return () => clearTimeout(t);
  }, [news, myTurn]);
  return { news, clear: () => setNews([]) };
}

export function SideBetToast({ view, run, myTurn }: Props) {
  const meId = view.you.playerId;
  const cur = view.settings.rules.payout.currency || 'kr';
  const { news, clear } = useFreshNews(view, myTurn);
  const candidates = view.sideBets.filter(
    (b) => canTakeSideBet(b, meId) && (!meId || !b.declinedIds.includes(meId)),
  );
  const now = useNow(candidates.length > 0, 250);
  const active = candidates.filter((b) => b.expiresAt > now);
  const bet = active[0];
  const results = view.sideBets.filter((b) => news.some((n) => !n.takerId && n.id === b.id));
  const items = news.flatMap((n) => {
    const b = view.sideBets.find((x) => x.id === n.id);
    if (!b) return [];
    const said = n.takerId
      ? { text: `${b.takers.find((t) => t.playerId === n.takerId)?.name} vedder imot · ${formatChips(takerStakeOf(b))} ${cur}`, tone: '' }
      : sideBetOutcome(b, meId, cur)!;
    return [{ key: `${n.id}:${n.takerId ?? ''}`, claim: describeSideBet(b), ...said }];
  });
  const title = !results.length ? 'Sidebet godtatt' : results.length < items.length ? 'Sidebets' : items.length > 1 ? 'Sidebets avgjort' : 'Sidebet avgjort';
  const takerStake = bet ? takerStakeOf(bet) : 0;
  // Always mounted, and without the countdown, so screen readers hear each message once.
  const announcement = (
    <p className="sr-only" role="status">
      {items.length ? items.map((o) => `${o.claim}: ${o.text}`).join('. ') : bet && `${bet.creatorName} utfordrer: ${describeSideBet(bet)}, ${formatChips(takerStake)} ${cur}`}
    </p>
  );
  if (items.length) {
    const net = sideBetNets(results)[meId!] ?? 0;
    return (
      <>
        {announcement}
        {myTurn ? (
          <p className="sb-toast sb-toast--mini" aria-hidden="true">
            {items.length === 1 ? `Sidebet · ${items[0].text}` : !results.length ? `${title} · ${items.length}` : `Sidebets · ${net > 0 ? '+' : net < 0 ? '−' : ''}${formatChips(Math.abs(net))} ${cur}`}
          </p>
        ) : (
          <aside className="sb-toast" aria-label={title}>
            <div className="sb-head">
              <span className="sb-toast__who">{title}</span>
              <button className="btn btn--fold btn--sm" onClick={clear}>OK</button>
            </div>
            {items.map((o) => (
              <div key={o.key}>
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
          Sidebet · {formatChips(takerStake)} {cur}{active.length > 1 ? ` · +${active.length - 1}` : ''}
        </p>
      </>
    );
  }

  const leftMs = Math.max(0, bet.expiresAt - now);
  const frac = bet.windowMs > 0 ? Math.min(1, leftMs / bet.windowMs) : 0;
  const secs = Math.max(1, Math.ceil(leftMs / 1000));
  const oddsLabel = formatOdds(bet);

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
          {takerStake !== bet.amount
            ? `Du legger ${formatChips(takerStake)} for å vinne ${formatChips(bet.amount)} ${cur} (${oddsLabel})`
            : `${formatChips(bet.amount)} ${cur} (1:1)`}
          {bet.maxTakers > 1 ? ` · ${bet.takers.length}/${bet.maxTakers} tatt` : ''}
        </p>
        <span className="sb-bar" aria-hidden="true">
          <span style={{ transform: `scaleX(${frac})` }} />
        </span>
        <div className="sb-toast__actions">
          <SideBetTake key={bet.id} price={`${formatChips(takerStake)} ${cur}`} onTake={() => void run('sidebet:take', bet.id)} />
          <button className="btn btn--fold btn--sm" onClick={() => void run('sidebet:decline', bet.id)}>
            Ignorer
          </button>
        </div>
      </aside>
    </>
  );
}
