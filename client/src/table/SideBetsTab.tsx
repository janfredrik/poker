import { useEffect, useMemo, useState } from 'react';
import type { FlopProp, SideBetKind, SideBetView, TableView } from '../../../shared/types';
import { formatChips } from '../../../shared/presets';
import {
  canTakeSideBet, computeSideBetTerms, describeSideBet, FLOP_PROP_LABELS, formatOdds,
  SIDEBET_MAX_AMOUNT, SIDEBET_MIN_AMOUNT, takerStakeOf,
} from '../../../shared/sidebets';
import { useNow } from '../lib/media';
import { SideBetTake } from './SideBetTake';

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

const AMOUNTS = [50, 100, 200, 500] as const;
const HAND_LIMITS = [5, 10, 15, 20] as const;
const FLOP_PROPS: readonly FlopProp[] = ['pair', 'ace', 'monochrome', 'red'];

function formatLeft(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `${m}m ${rem}s` : `${m} min`;
}

/** What a finished bet meant for this viewer; null while it is still running. */
export function sideBetOutcome(bet: SideBetView, meId: string | null, cur: string): { text: string; tone: '' | 'is-up' | 'is-down' } | null {
  if (bet.status === 'void') return { text: bet.reason ?? 'Annullert', tone: '' };
  if (bet.status !== 'settled' || bet.creatorWon == null) return null;
  const takerStake = takerStakeOf(bet);
  const creatorWinPot = takerStake * bet.takers.length;
  const creatorLossPot = bet.amount * bet.takers.length;
  const isCreator = bet.creatorId === meId;
  if (isCreator || bet.takers.some((t) => t.playerId === meId)) {
    const won = bet.creatorWon === isCreator;
    const sum = formatChips(isCreator
      ? (won ? creatorWinPot : creatorLossPot)
      : (won ? bet.amount : takerStake));
    return won ? { text: `Du vant +${sum} ${cur}`, tone: 'is-up' } : { text: `Du tapte −${sum} ${cur}`, tone: 'is-down' };
  }
  return {
    text: bet.creatorWon
      ? `${bet.creatorName} vant ${formatChips(creatorWinPot)} ${cur}`
      : `${bet.takers.map((t) => t.name).join(', ')} vant ${formatChips(creatorLossPot)} ${cur}`,
    tone: '',
  };
}

export function SideBetsTab({ view, run }: Props) {
  const me = view.players.find((p) => p.id === view.you.playerId) ?? null;
  const cur = view.settings.rules.payout.currency || 'kr';
  const isTourney = view.settings.rules.levelMinutes > 0;
  const alive = useMemo(
    () => view.players.filter((p) => (p.status === 'seated' || p.place === null) && p.place == null && (p.stack > 0 || p.inHand || p.status === 'seated')),
    [view.players],
  );
  const otherParticipants = useMemo(
    () => view.players.filter((p) => p.id !== me?.id && (p.status === 'seated' || p.place != null)),
    [view.players, me?.id],
  );

  const rebuyOpen = Boolean(
    view.settings.rules.rebuy.enabled && (
      (view.clock.rebuyEndsInMs != null && view.clock.rebuyEndsInMs > 0)
      || (view.settings.rules.rebuy.untilMinutes === 0 && (view.settings.rules.rebuy.untilLevel === 0 || view.clock.levelIndex + 1 <= view.settings.rules.rebuy.untilLevel))
    ),
  );

  const availableKinds = useMemo<readonly (readonly [SideBetKind, string])[]>(() => {
    if (!isTourney) return [['flop_prop', 'Neste flopp']];
    return [
      ['winner', 'Vinner'],
      ['next_out', 'Neste ut'],
      ['last_longer', 'Duell'],
      ['hands_to_out', 'Hender til ut'],
      ...(rebuyOpen ? [['next_rebuy', 'Neste rebuy'] as const] : []),
      ['bounty', 'Knockout'],
      ['flop_prop', 'Neste flopp'],
    ];
  }, [isTourney, rebuyOpen]);

  const [kind, setKind] = useState<SideBetKind>(isTourney ? 'winner' : 'flop_prop');
  const [targetId, setTargetId] = useState('');
  const [otherId, setOtherId] = useState('');
  const [handsLimit, setHandsLimit] = useState(10);
  const [flopProp, setFlopProp] = useState<FlopProp>('pair');
  const [autoOdds, setAutoOdds] = useState(true);
  const [amount, setAmount] = useState('100');
  const [maxTakers, setMaxTakers] = useState(1);
  const [windowSeconds, setWindowSeconds] = useState(60);
  const [creating, setCreating] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!availableKinds.some(([id]) => id === kind)) {
      setKind(availableKinds[0][0]);
    }
  }, [availableKinds, kind]);

  const needsTarget = kind !== 'hands_to_out' && kind !== 'flop_prop';
  const targetChoices = useMemo(
    () => (kind === 'next_out' || kind === 'next_rebuy' ? alive.filter((p) => p.id !== me?.id) : alive),
    [alive, kind, me?.id],
  );
  const otherChoices = useMemo(
    () => alive.filter((p) => p.id !== targetId && p.id !== me?.id),
    [alive, targetId, me?.id],
  );

  useEffect(() => {
    if (!needsTarget) return;
    if (!targetChoices.some((p) => p.id === targetId)) {
      const preferred = (kind === 'winner' || kind === 'bounty') && me && targetChoices.some((p) => p.id === me.id)
        ? me.id
        : targetChoices[0]?.id ?? '';
      setTargetId(preferred);
    }
  }, [needsTarget, targetChoices, targetId, kind, me]);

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
    && (view.status === 'running' || view.status === 'paused')
    && alive.length >= 2,
  );

  const parsedAmount = Math.max(0, Math.round(Number(amount) || 0));
  const amountValid = parsedAmount >= SIDEBET_MIN_AMOUNT && parsedAmount <= SIDEBET_MAX_AMOUNT;
  const maxRisk = parsedAmount * maxTakers;

  const bb = view.clock.level.bb || 1;
  const preview = useMemo(() => computeSideBetTerms(
    Math.max(1, parsedAmount),
    autoOdds,
    {
      kind,
      targetId: needsTarget ? targetId : '',
      otherId: kind === 'last_longer' ? otherId : null,
      handsLimit: kind === 'hands_to_out' ? handsLimit : null,
      flopProp: kind === 'flop_prop' ? flopProp : null,
    },
    { alive: alive.map((p) => ({ id: p.id, stack: p.stack + p.committed })), bb },
  ), [parsedAmount, autoOdds, kind, needsTarget, targetId, otherId, handsLimit, flopProp, alive, bb]);

  const canSubmit = canCreate
    && amountValid
    && (!needsTarget || Boolean(targetId))
    && (kind !== 'last_longer' || Boolean(otherId));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      await run('sidebet:create', {
        kind,
        targetId: needsTarget ? targetId : '',
        otherId: kind === 'last_longer' ? otherId : null,
        handsLimit: kind === 'hands_to_out' ? handsLimit : null,
        flopProp: kind === 'flop_prop' ? flopProp : null,
        autoOdds,
        amount: parsedAmount,
        maxTakers,
        windowSeconds,
      });
      setCreating(false);
    } catch {
      // TablePage shows the error toast
    } finally {
      setSubmitting(false);
    }
  };

  const openBets = view.sideBets.filter((b) => b.status === 'open').reverse();
  const lockedBets = view.sideBets.filter((b) => b.status === 'locked').reverse();
  const pastBets = view.sideBets
    .filter((b) => b.status === 'settled' || b.status === 'void')
    .reverse();

  return (
    <div className="drawer__body">
      {!canCreate && (
        <p className="drawer__note">
          {view.status === 'waiting'
            ? 'Sidebets åpner så snart spillet starter.'
            : view.status === 'finished'
              ? 'Turneringen er ferdig. Se sluttresultatet i Regnskap.'
              : 'Velg et sete ved bordet for å foreslå eller ta sidebets.'}
        </p>
      )}

      {canCreate && creating && (
        <form className="sb-form" onSubmit={submit}>
          <div className="sb-head">
            <h3 className="drawer__h">Ny utfordring</h3>
            <button type="button" className="btn btn--fold btn--sm" onClick={() => setCreating(false)}>Avbryt</button>
          </div>
          {availableKinds.length > 1 && (
            <div className="sb-kinds" role="group" aria-label="Type sidebet">
              {availableKinds.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`chip-pill ${kind === id ? 'is-active' : ''}`}
                  aria-pressed={kind === id}
                  onClick={() => setKind(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {needsTarget && (
            <div className="sb-form__row">
              <label className="field">
                <span className="field__label">
                  {kind === 'winner' ? 'Hvem vinner?'
                    : kind === 'next_out' ? 'Hvem ryker ut neste?'
                      : kind === 'next_rebuy' ? 'Hvem tar neste rebuy?'
                        : kind === 'bounty' ? 'Hvem slår ut neste spiller?'
                          : 'Hvem holder lengst?'}
                </span>
                <select value={targetId} onChange={(e) => setTargetId(e.target.value)} disabled={targetChoices.length === 0}>
                  {targetChoices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
              {kind === 'last_longer' && (
                <label className="field">
                  <span className="field__label">Lenger enn</span>
                  <select value={otherId} onChange={(e) => setOtherId(e.target.value)} disabled={otherChoices.length === 0}>
                    {otherChoices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
              )}
            </div>
          )}

          {kind === 'hands_to_out' && (
            <div className="field">
              <span className="field__label">Noen blir slått ut innen</span>
              <div className="seg" role="group" aria-label="Antall hender">
                {HAND_LIMITS.map((n) => (
                  <button key={n} type="button" aria-pressed={handsLimit === n} onClick={() => setHandsLimit(n)}>
                    {n} hender
                  </button>
                ))}
              </div>
            </div>
          )}

          {kind === 'flop_prop' && (
            <div className="field">
              <span className="field__label">Hva skjer på neste flopp?</span>
              <select value={flopProp} onChange={(e) => setFlopProp(e.target.value as FlopProp)} aria-label="Flopp-hendelse">
                {FLOP_PROPS.map((fp) => (
                  <option key={fp} value={fp}>{FLOP_PROP_LABELS[fp]}</option>
                ))}
              </select>
              <p className="field__hint">Gjelder første flopp fra neste hånd som starter etter at noen vedder imot.</p>
            </div>
          )}

          {(kind === 'next_out' || kind === 'bounty') && rebuyOpen && (
            <p className="field__hint">Avgjøres ved første permanente utslagning (etter rebuy-perioden).</p>
          )}

          {kind === 'hands_to_out' && rebuyOpen && (
            <p className="field__hint">Teller når noen går tom for chips, også om de tar rebuy.</p>
          )}

          <div className="field">
            <span className="field__label">Odds</span>
            <div className="seg" role="group" aria-label="Oddsmodus">
              <button type="button" aria-pressed={autoOdds} onClick={() => setAutoOdds(true)}>
                Auto ({preview.odds.toFixed(1)}x)
              </button>
              <button type="button" aria-pressed={!autoOdds} onClick={() => setAutoOdds(false)}>
                1:1
              </button>
            </div>
          </div>

          <div className="sb-form__row">
            <label className="field">
              <span className="field__label">Din innsats ({cur})</span>
              <input
                inputMode="numeric"
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/\D/g, '').slice(0, 4))}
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

          {!amountValid && (
            <p className="field__hint">Innsats må være mellom {SIDEBET_MIN_AMOUNT} og {formatChips(SIDEBET_MAX_AMOUNT)} {cur}.</p>
          )}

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
              Risiko: <b>{formatChips(maxRisk)} {cur}</b> · Mulig gevinst: <b>+{formatChips(preview.takerAmount * maxTakers)} {cur}</b>
              {autoOdds && <> · Motpart legger {formatChips(preview.takerAmount)} {cur}</>}
            </span>
            <button className="btn btn--quiet btn--sm" disabled={submitting || !canSubmit}>
              Legg ut
            </button>
          </div>
        </form>
      )}

      <section className="sb-list">
        <div className="sb-head">
          <h3 className="drawer__h">Åpne</h3>
          {canCreate && !creating && (
            <button type="button" className="btn btn--quiet btn--sm" onClick={() => setCreating(true)}>Ny utfordring</button>
          )}
        </div>
        {openBets.length === 0 ? (
          <p className="drawer__note">Ingen åpne sidebets akkurat nå.</p>
        ) : openBets.map((b) => (
          <SideBetCard key={b.id} bet={b} meId={me?.id ?? null} isHost={view.you.isHost} cur={cur} now={now} run={run} />
        ))}
      </section>

      {([['Inngåtte', lockedBets], ['Avgjorte', pastBets]] as const).map(([title, bets]) => bets.length > 0 && (
        <details key={title} className="sb-fold">
          <summary>{title} · {bets.length}</summary>
          <div className="sb-list">
            {bets.map((b) => (
              <SideBetCard key={b.id} bet={b} meId={me?.id ?? null} isHost={view.you.isHost} cur={cur} now={now} run={run} />
            ))}
          </div>
        </details>
      ))}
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
  const ignored = canTake && !!meId && bet.declinedIds.includes(meId);
  const mine = bet.creatorId === meId;
  const canCancel = open && (mine || isHost);
  const takerStake = takerStakeOf(bet);
  const oddsLabel = formatOdds(bet);

  const outcome = sideBetOutcome(bet, meId, cur);

  return (
    <article className={`sb-item sb-item--${bet.status} ${ignored ? 'is-ignored' : ''}`}>
      <div className="sb-item__head">
        <span className="sb-item__claim">{describeSideBet(bet)}</span>
        <span className="sb-item__amt">
          {takerStake !== bet.amount
            ? `${formatChips(bet.amount)} → ${formatChips(takerStake)} ${cur}`
            : `${formatChips(bet.amount)} ${cur}`}
        </span>
      </div>
      <p className="sb-item__meta">
        <span>{bet.creatorName}</span>
        <span>·</span>
        <span>{oddsLabel}</span>
        <span>·</span>
        {bet.takers.length > 0
          ? <span>Mot: {bet.takers.map((t) => t.name).join(', ')}{bet.maxTakers > 1 ? ` (${bet.takers.length}/${bet.maxTakers})` : ''}</span>
          : <span>Venter på motpart{bet.maxTakers > 1 ? ` (0/${bet.maxTakers})` : ''}</span>}
        {open && <><span>·</span><span>{formatLeft(leftMs)}</span></>}
        {ignored && <><span>·</span><span>Ignorert</span></>}
      </p>
      {open && (
        <span className="sb-bar" aria-hidden="true">
          <span style={{ transform: `scaleX(${frac})` }} />
        </span>
      )}
      {outcome && (
        <p className={`sb-item__outcome ${outcome.tone}`}>
          {outcome.text}{bet.status === 'settled' && bet.reason ? ` · ${bet.reason}` : ''}
        </p>
      )}
      {(canTake || canCancel) && (
        <div className="sb-item__actions">
          {canTake && (
            <>
              <SideBetTake price={`${formatChips(takerStake)} ${cur}`} onTake={() => void run('sidebet:take', bet.id)} />
              {!ignored && (
                <button className="btn btn--fold btn--sm" onClick={() => void run('sidebet:decline', bet.id)}>
                  Ignorer
                </button>
              )}
            </>
          )}
          {canCancel && (
            <button className={`btn btn--sm ${mine ? 'btn--fold' : 'btn--danger sb-item__host'}`} onClick={() => void run('sidebet:cancel', bet.id)}>
              {bet.takers.length > 0 ? 'Lukk for flere' : mine ? 'Trekk tilbake' : 'Fjern'}{mine ? '' : ' (vert)'}
            </button>
          )}
        </div>
      )}
    </article>
  );
}
