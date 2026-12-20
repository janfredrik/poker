import type { TableView } from '../../../shared/types';
import { formatChips } from '../../../shared/presets';
import { canTakeSideBet, describeSideBet } from '../../../shared/sidebets';
import { useNow } from '../lib/media';

interface Props {
  view: TableView;
  run: (event: string, payload?: unknown) => Promise<unknown>;
  myTurn: boolean;
}

export function SideBetToast({ view, run, myTurn }: Props) {
  const meId = view.you.playerId;
  const cur = view.settings.rules.payout.currency || 'kr';
  const candidates = view.sideBets.filter(
    (b) => canTakeSideBet(b, meId) && (!meId || !b.declinedIds.includes(meId)),
  );
  const now = useNow(candidates.length > 0, 250);
  const active = candidates.filter((b) => b.expiresAt > now);
  const bet = active[0];
  if (!bet) return null;

  const leftMs = Math.max(0, bet.expiresAt - now);
  const frac = bet.windowMs > 0 ? Math.min(1, leftMs / bet.windowMs) : 0;
  const secs = Math.max(1, Math.ceil(leftMs / 1000));

  return (
    <aside className={`sb-toast ${myTurn ? 'is-quiet' : ''}`} aria-live="polite" aria-label="Nytt sidebet-forslag">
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
        <button className="btn btn--quiet btn--sm" onClick={() => void run('sidebet:take', bet.id)}>
          Vedde imot · {formatChips(bet.amount)} {cur}
        </button>
        <button className="btn btn--fold btn--sm" onClick={() => void run('sidebet:decline', bet.id)}>
          Ignorer
        </button>
      </div>
    </aside>
  );
}
