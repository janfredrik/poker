import { useEffect, useMemo, useState } from 'react';
import type { SideBetKind, SideBetView, TableView } from '../../../shared/types';
import { formatChips } from '../../../shared/presets';
import { canTakeSideBet, describeSideBet } from '../../../shared/sidebets';
import { useNow } from '../lib/media';

interface Props {
  view: TableView;
  run: (event: string, payload?: unknown) => Promise<unknown>;
}

const WINDOWS = [
  { seconds: 30, label: '30 s' },
  { seconds: 60, label: '60 s' },
  { seconds: 120, label: '2 min' },
  { seconds: 300, label: '5 min' },
] as const;

const AMOUNTS = [50, 100, 200] as const;

function formatLeft(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `${m}m ${rem}s` : `${m} min`;
}

export function SideBetsTab({ view, run }: Props) {
  const me = view.players.find((p) => p.id === view.you.playerId) ?? null;
  const cur = view.settings.rules.payout.currency || 'kr';
  const alive = useMemo(
    () => view.players.filter((p) => (p.status === 'seated' || p.place === null) && p.place == null && (p.stack > 0 || p.inHand || p.status === 'seated')),
    [view.players],
  );
  const otherParticipants = useMemo(
    () => view.players.filter((p) => p.id !== me?.id && (p.status === 'seated' || p.place != null)),
    [view.players, me?.id],
  );

  const [kind, setKind] = useState<SideBetKind>('winner');
  const [targetId, setTargetId] = useState('');
  const [otherId, setOtherId] = useState('');
  const [amount, setAmount] = useState('100');
  const [maxTakers, setMaxTakers] = useState(1);
  const [windowSeconds, setWindowSeconds] = useState(60);
  const [submitting, setSubmitting] = useState(false);

  const targetChoices = useMemo(
    () => (kind === 'next_out' ? alive.filter((p) => p.id !== me?.id) : alive),
    [alive, kind, me?.id],
  );
  const otherChoices = useMemo(
    () => alive.filter((p) => p.id !== targetId && p.id !== me?.id),
    [alive, targetId, me?.id],
  );

  useEffect(() => {
    if (!targetChoices.some((p) => p.id === targetId)) {
      const preferred = kind === 'winner' && me && targetChoices.some((p) => p.id === me.id)
        ? me.id
        : targetChoices[0]?.id ?? '';
      setTargetId(preferred);
    }
  }, [targetChoices, targetId, kind, me]);

  useEffect(() => {
    if (kind !== 'last_longer') return;
    if (!otherChoices.some((p) => p.id === otherId)) {
      setOtherId(otherChoices[0]?.id ?? '');
    }
  }, [kind, otherChoices, otherId]);

  const maxAllowedTakers = Math.max(1, otherParticipants.length);
  useEffect(() => {
    if (maxTakers > maxAllowedTakers) setMaxTakers(maxAllowedTakers);
  }, [maxTakers, maxAllowedTakers]);

  const hasOpen = view.sideBets.some((b) => b.status === 'open');
  const now = useNow(hasOpen, 500);

  const canCreate = Boolean(
    me
    && view.settings.rules.levelMinutes > 0
    && (view.status === 'running' || view.status === 'paused')
    && alive.length >= 2,
  );

  const rebuyOpen = Boolean(
    view.settings.rules.rebuy.enabled && (
      (view.clock.rebuyEndsInMs != null && view.clock.rebuyEndsInMs > 0)
      || (view.settings.rules.rebuy.untilMinutes === 0 && (view.settings.rules.rebuy.untilLevel === 0 || view.clock.levelIndex + 1 <= view.settings.rules.rebuy.untilLevel))
    ),
  );

  const parsedAmount = Math.max(0, Math.round(Number(amount) || 0));
  const maxRisk = parsedAmount * maxTakers;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCreate || parsedAmount < 1 || !targetId || (kind === 'last_longer' && !otherId)) return;
    setSubmitting(true);
    try {
      await run('sidebet:create', {
        kind,
        targetId,
        otherId: kind === 'last_longer' ? otherId : null,
        amount: parsedAmount,
        maxTakers,
        windowSeconds,
      });
    } catch {
      // TablePage shows the error toast
    } finally {
      setSubmitting(false);
    }
  };

  const activeBets = [...view.sideBets]
    .filter((b) => b.status === 'open' || b.status === 'locked')
    .reverse();
  const pastBets = [...view.sideBets]
    .filter((b) => b.status === 'settled' || b.status === 'void')
    .reverse();

  return (
    <div className="drawer__body">
      {canCreate ? (
        <form className="sb-form" onSubmit={submit}>
          <h3 className="drawer__h">Ny utfordring (1:1)</h3>
          <div className="seg" role="group" aria-label="Type sidebet">
            {([
              ['winner', 'Vinner'],
              ['next_out', 'Neste ut'],
              ['last_longer', 'Duell'],
            ] as const).map(([id, label]) => (
              <button key={id} type="button" aria-pressed={kind === id} onClick={() => setKind(id)}>{label}</button>
            ))}
          </div>

          <div className="sb-form__row">
            <label className="field">
              <span className="field__label">
                {kind === 'winner' ? 'Hvem vinner?' : kind === 'next_out' ? 'Hvem ryker ut neste?' : 'Holder lengst'}
              </span>
              <select value={targetId} onChange={(e) => setTargetId(e.target.value)} disabled={targetChoices.length === 0}>
                {targetChoices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            {kind === 'last_longer' && (
              <label className="field">
                <span className="field__label">Mot spiller</span>
                <select value={otherId} onChange={(e) => setOtherId(e.target.value)} disabled={otherChoices.length === 0}>
                  {otherChoices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
            )}
          </div>

          {kind === 'next_out' && rebuyOpen && (
            <p className="field__hint">Avgjøres ved første permanente utslagning (etter rebuy-perioden).</p>
          )}

          <div className="sb-form__row">
            <label className="field">
              <span className="field__label">Innsats ({cur})</span>
              <input
                inputMode="numeric"
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/\D/g, '').slice(0, 6))}
                aria-label={`Innsats i ${cur}`}
              />
            </label>
            <label className="field">
              <span className="field__label">Maks motparter</span>
              <select value={maxTakers} onChange={(e) => setMaxTakers(Number(e.target.value))}>
                {Array.from({ length: maxAllowedTakers }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>{n === 1 ? '1 (1-mot-1)' : `Opptil ${n} stk`}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="sb-presets" role="group" aria-label="Hurtigvalg beløp">
            {AMOUNTS.map((n) => (
              <button key={n} type="button" className="chip-pill" onClick={() => setAmount(String(n))}>
                {formatChips(n)} {cur}
              </button>
            ))}
          </div>

          <div className="field">
            <span className="field__label">Svarfrist</span>
            <div className="seg" role="group" aria-label="Svarfrist">
              {WINDOWS.map((w) => (
                <button key={w.seconds} type="button" aria-pressed={windowSeconds === w.seconds} onClick={() => setWindowSeconds(w.seconds)}>
                  {w.label}
                </button>
              ))}
            </div>
          </div>

          <div className="sb-form__foot">
            <span className="sb-risk">
              Maks risiko: <b>{formatChips(maxRisk)} {cur}</b>
            </span>
            <button
              className="btn btn--quiet btn--sm"
              disabled={submitting || parsedAmount < 1 || !targetId || (kind === 'last_longer' && !otherId)}
            >
              Legg ut
            </button>
          </div>
        </form>
      ) : (
        <p className="drawer__note">
          {view.status === 'waiting'
            ? 'Sidebets åpner så snart turneringen starter.'
            : view.status === 'finished'
              ? 'Turneringen er ferdig. Se sluttresultatet i Regnskap.'
              : 'Velg et sete ved bordet for å foreslå eller ta sidebets.'}
        </p>
      )}

      <section className="sb-list">
        <h3 className="drawer__h">Åpne og aktive</h3>
        {activeBets.length === 0 ? (
          <p className="drawer__note">Ingen aktive sidebets akkurat nå.</p>
        ) : activeBets.map((b) => (
          <SideBetCard key={b.id} bet={b} meId={me?.id ?? null} isHost={view.you.isHost} cur={cur} now={now} run={run} />
        ))}
      </section>

      {pastBets.length > 0 && (
        <section className="sb-list">
          <h3 className="drawer__h">Avgjorte</h3>
          {pastBets.map((b) => (
            <SideBetCard key={b.id} bet={b} meId={me?.id ?? null} isHost={view.you.isHost} cur={cur} now={now} run={run} />
          ))}
        </section>
      )}
    </div>
  );
}

function SideBetCard({ bet, meId, isHost, cur, now, run }: {
  bet: SideBetView; meId: string | null; isHost: boolean; cur: string; now: number; run: Props['run'];
}) {
  const open = bet.status === 'open';
  const leftMs = open ? Math.max(0, bet.expiresAt - now) : 0;
  const frac = open && bet.windowMs > 0 ? Math.min(1, leftMs / bet.windowMs) : 0;
  const canTake = canTakeSideBet(bet, meId) && leftMs > 0;
  const canCancel = open && (bet.creatorId === meId || isHost);
  const myTaken = !!meId && bet.takers.some((t) => t.playerId === meId);
  const totalPot = bet.amount * bet.takers.length;

  let outcomeText: string | null = null;
  let outcomeClass = '';
  if (bet.status === 'settled' && bet.creatorWon != null) {
    if (bet.creatorId === meId) {
      outcomeText = bet.creatorWon ? `Du vant +${formatChips(totalPot)} ${cur}` : `Du tapte −${formatChips(totalPot)} ${cur}`;
      outcomeClass = bet.creatorWon ? 'is-up' : 'is-down';
    } else if (myTaken) {
      outcomeText = !bet.creatorWon ? `Du vant +${formatChips(bet.amount)} ${cur}` : `Du tapte −${formatChips(bet.amount)} ${cur}`;
      outcomeClass = !bet.creatorWon ? 'is-up' : 'is-down';
    } else {
      outcomeText = bet.creatorWon
        ? `${bet.creatorName} vant ${formatChips(totalPot)} ${cur}`
        : `${bet.takers.map((t) => t.name).join(', ')} vant`;
    }
  } else if (bet.status === 'void') {
    outcomeText = bet.reason ?? 'Annullert';
  }

  return (
    <article className={`sb-item sb-item--${bet.status}`}>
      <div className="sb-item__head">
        <span className="sb-item__claim">{describeSideBet(bet)}</span>
        <span className="sb-item__amt">{formatChips(bet.amount)} {cur}</span>
      </div>
      <p className="sb-item__meta">
        <span>{bet.creatorName}</span>
        <span>·</span>
        {bet.takers.length > 0
          ? <span>Mot: {bet.takers.map((t) => t.name).join(', ')}{bet.maxTakers > 1 ? ` (${bet.takers.length}/${bet.maxTakers})` : ''}</span>
          : <span>Venter på motpart{bet.maxTakers > 1 ? ` (0/${bet.maxTakers})` : ''}</span>}
        {open && <><span>·</span><span>{formatLeft(leftMs)}</span></>}
      </p>
      {open && (
        <span className="sb-bar" aria-hidden="true">
          <span style={{ transform: `scaleX(${frac})` }} />
        </span>
      )}
      {outcomeText && (
        <p className={`sb-item__outcome ${outcomeClass}`}>
          {outcomeText}{bet.status === 'settled' && bet.reason ? ` · ${bet.reason}` : ''}
        </p>
      )}
      {(canTake || canCancel) && (
        <div className="sb-item__actions">
          {canTake && (
            <>
              <button className="btn btn--quiet btn--sm" onClick={() => void run('sidebet:take', bet.id)}>
                Vedde imot · {formatChips(bet.amount)} {cur}
              </button>
              <button className="btn btn--fold btn--sm" onClick={() => void run('sidebet:decline', bet.id)}>
                Ignorer
              </button>
            </>
          )}
          {canCancel && (
            <button className="btn btn--fold btn--sm" onClick={() => void run('sidebet:cancel', bet.id)}>
              {bet.takers.length === 0 ? 'Trekk tilbake' : 'Lukk for flere'}
            </button>
          )}
        </div>
      )}
    </article>
  );
}
