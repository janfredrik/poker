import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server, type Socket } from 'socket.io';
import { BUILT_IN_RULESETS, sanitizeRules } from '../shared/presets';
import { isReaction, type SeatReactionEvent } from '../shared/reactions';
import type { Ack, RtcPeer, RuleSet, TableSettings } from '../shared/types';
import { archiveResult, deleteRuleSet, deleteTableFile, flushAll, listResults, listRuleSets, loadTables, saveRuleSet, saveTable } from './store';
import { cleanName, GameError, Table } from './table';
import { createDemoTable, driveBots, stopBots } from './demo';
import { dealerForget, dealerOnChange, dealerSocket, mountDealer } from './dealer'; // AI-dealer
import { forgetRtcConfig, rtcConfigFor, startUsageWatch, stunOnly, usageSummary } from './turn';

const PORT = Number(process.env.PORT ?? 3000);
const here = dirname(fileURLToPath(import.meta.url));
const CLIENT_DIR = [join(here, 'client'), join(here, '..', 'dist', 'client')].find((d) => existsSync(join(d, 'index.html')));

/* ---------------- access ---------------- */

/** When set, opening a table, saving or deleting rule sets and reading the season results require this code. Joining a table by link stays open. */
const CREATE_CODE = (process.env.CREATE_CODE ?? '').trim();
const digest = (s: string) => createHash('sha256').update(s).digest();
function codeOk(input: unknown): boolean {
  if (!CREATE_CODE) return true;
  return timingSafeEqual(digest(String(input ?? '').trim()), digest(CREATE_CODE));
}

/** Proxies we accept X-Forwarded-For from: loopback and private networks (nginx on the host reaches the container via the Docker bridge). */
const TRUSTED_PROXY = 'loopback, linklocal, uniquelocal';
const isTrustedHop = (a: string) => /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|f[cd]|fe80:)/i.test(a);

/** Client IP for a raw request (sockets), mirroring Express' `trust proxy` above: walk X-Forwarded-For from the right past trusted hops. */
function clientIp(req: IncomingMessage): string {
  const strip = (a: string) => a.trim().replace(/^::ffff:/i, '');
  const xff = String(req.headers['x-forwarded-for'] ?? '').split(',').map(strip).filter(Boolean);
  const hops = [strip(req.socket.remoteAddress ?? '?'), ...xff.reverse()];
  return hops.find((a) => !isTrustedHop(a)) ?? hops[hops.length - 1];
}

/** Fixed-window counter per key (client IP). Returns false once the key is over its limit for the window; cost 0 only checks. */
function ipLimiter(windowMs: number, max: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (key: string, cost = 1) => {
    const now = Date.now();
    let h = hits.get(key);
    if (!h || now > h.reset) { h = { n: 0, reset: now + windowMs }; hits.set(key, h); }
    if (hits.size > 5000) for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
    h.n += cost;
    return h.n <= max;
  };
}

const HOUR = 60 * 60 * 1000;
/** Attempts to open a table per IP and hour; wrong codes count, which also slows down guessing. */
const allowCreate = ipLimiter(HOUR, 10);
/** Wrong codes over HTTP per IP and hour. Right ones are free, since every season visit sends the code. */
const allowWrongCode = ipLimiter(HOUR, 10);
const allowDemo = ipLimiter(HOUR, 15);
/** Live demo tables a single IP may have at once. */
const MAX_DEMOS_PER_IP = 3;
/** Live demo tables on the whole server. */
const MAX_DEMOS = 50;
const demoOwner = new Map<string, string>();

/* ---------------- state ---------------- */

const tables = new Map<string, Table>();
for (const t of loadTables()) register(t);
console.log(`[poker] restored ${tables.size} table(s)`);

/** One-time codes for moving a seat to another device (QR handoff). */
interface Handoff { tableId: string; playerId: string; keepCam: boolean; expires: number }
const handoffs = new Map<string, Handoff>();
const HANDOFF_MS = 5 * 60 * 1000;

function register(t: Table) {
  tables.set(t.id, t);
  t.onChange = () => {
    if (!t.demo) saveTable(t);
    broadcast(t);
    driveBots(t);
    dealerOnChange(t); // AI-dealer
  };
}

/* ---------------- http ---------------- */

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', TRUSTED_PROXY);
app.use(express.json({ limit: '64kb' }));

app.get('/api/health', (_req, res) => { res.json({ ok: true, tables: tables.size, turn: usageSummary() }); });

app.get('/api/config', (_req, res) => { res.json({ needsCode: Boolean(CREATE_CODE) }); });

/** Rule set changes and season results need the same code as opening a table (sent as the `x-create-code` header). */
const requireCode: express.RequestHandler = (req, res, next) => {
  const code = req.get('x-create-code')?.trim();
  const ip = req.ip ?? '?';
  // Check the limit before the code, or a lucky guess would still get through. A missing code is not a guess.
  const allowed = !CREATE_CODE || allowWrongCode(ip, 0);
  if (allowed && codeOk(code)) { next(); return; }
  if (!allowed || (code && !allowWrongCode(ip))) { res.status(429).json({ error: 'For mange forsøk. Prøv igjen om en time.' }); return; }
  res.status(403).json({ error: 'Feil kode. Spør den som drifter serveren.' });
};

app.get('/api/season-results', requireCode, (_req, res) => { res.set('Cache-Control', 'no-store').json(listResults()); });

app.get('/api/rulesets', (_req, res) => { res.json(listRuleSets()); });
app.post('/api/rulesets', requireCode, (req, res) => {
  try { res.json(saveRuleSet(req.body as Partial<RuleSet>)); }
  catch (e) { res.status(400).json({ error: String((e as Error).message) }); }
});
app.delete('/api/rulesets/:id', requireCode, (req, res) => {
  if (BUILT_IN_RULESETS.some((b) => b.id === req.params.id)) { res.status(400).json({ error: 'Innebygde regelsett kan ikke slettes.' }); return; }
  deleteRuleSet(req.params.id);
  res.json({ ok: true });
});

const http = createServer(app);
const io = new Server(http, { cors: { origin: process.env.CORS_ORIGIN ?? false }, pingInterval: 10000, pingTimeout: 15000 });
mountDealer(app, io); // AI-dealer

if (CLIENT_DIR) {
  app.use(express.static(CLIENT_DIR, { index: false, maxAge: '1h', setHeaders: (res, path) => {
    if (path.includes('/assets/')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  } }));
  app.get(/^\/(?!api|socket\.io).*/, (_req, res) => { res.sendFile(join(CLIENT_DIR, 'index.html')); });
}

/* ---------------- sockets ---------------- */

interface SocketData { tableId?: string; playerId?: string }
type S = Socket & { data: SocketData };

function broadcast(t: Table) {
  const room = io.sockets.adapter.rooms.get(t.id);
  if (!room) return;
  const cache = new Map<string | null, unknown>();
  for (const sid of room) {
    const s = io.sockets.sockets.get(sid) as S | undefined;
    if (!s) continue;
    const pid = s.data.playerId ?? null;
    if (!cache.has(pid)) cache.set(pid, t.view(pid));
    s.emit('state', cache.get(pid));
  }
}

function rtcPeers(t: Table): RtcPeer[] {
  const room = io.sockets.adapter.rooms.get(t.id);
  const peers: RtcPeer[] = [];
  for (const sid of room ?? []) {
    const s = io.sockets.sockets.get(sid) as S | undefined;
    if (s) peers.push({ socketId: sid, playerId: s.data.playerId ?? null });
  }
  return peers;
}

function sendPeers(t: Table) { io.to(t.id).emit('rtc:peers', rtcPeers(t)); }

function guard<T>(ack: Ack<T> | undefined, fn: () => T | void) {
  try {
    const data = fn();
    ack?.({ ok: true, data: data as T });
  } catch (e) {
    if (!(e instanceof GameError)) console.error(e);
    ack?.({ ok: false, error: e instanceof GameError ? e.message : 'Noe gikk galt på serveren.' });
  }
}

function sanitizeSettings(input: Partial<TableSettings> & { rules?: Partial<RuleSet> }, prev?: TableSettings): TableSettings {
  return {
    name: String(input?.name ?? prev?.name ?? 'Poker').trim().slice(0, 40) || 'Poker',
    maxSeats: 9,
    requireApproval: input?.requireApproval ?? prev?.requireApproval ?? false,
    rules: sanitizeRules(input?.rules, prev?.rules ?? BUILT_IN_RULESETS[0]),
    dealer: prev?.dealer, // AI-dealer
  };
}

function packetBudget(max: number) {
  let recent: number[] = [];
  return () => {
    const now = Date.now();
    recent = recent.filter((t) => now - t < 5000);
    if (recent.length >= max) return false;
    recent.push(now);
    return true;
  };
}

io.on('connection', (raw) => {
  const s = raw as S;
  const table = () => {
    const t = s.data.tableId ? tables.get(s.data.tableId) : undefined;
    if (!t) throw new GameError('Bordet finnes ikke lenger.');
    return t;
  };
  const me = () => {
    const t = table();
    const p = t.player(s.data.playerId);
    if (!p) throw new GameError('Velg et sete ved bordet først.');
    return { t, p };
  };
  const attach = (t: Table, playerId: string | undefined) => {
    const old = t.player(s.data.playerId);
    if (old && old.id !== playerId) { old.connections = Math.max(0, old.connections - 1); t.connectionChanged(old); }
    s.data.playerId = playerId;
    const p = t.player(playerId);
    if (p && old?.id !== p.id) { p.connections++; t.connectionChanged(p); }
  };

  /** This socket is gone from its table (disconnected, or joined another table). */
  const release = () => {
    const t = s.data.tableId ? tables.get(s.data.tableId) : undefined;
    if (!t) return;
    const p = t.player(s.data.playerId);
    if (p) {
      p.connections = Math.max(0, p.connections - 1);
      if (p.connections === 0) { p.camOn = false; p.micOn = false; }
      t.connectionChanged(p);
    }
    t.onChange();
    sendPeers(t);
  };

  const allowGamePacket = packetBudget(30);
  const allowReaction = packetBudget(5);
  // Offers, answers and trickled ICE candidates arrive in bursts for every peer at the table.
  const allowSignal = packetBudget(512);
  s.use((packet, next) => {
    const event = packet[0];
    const ok = event === 'reaction' ? allowReaction() : event === 'rtc:signal' ? allowSignal() : allowGamePacket();
    if (ok) { next(); return; }
    // Answer a dropped call instead of leaving the client to time out with "Serveren svarte ikke".
    const ack = packet[packet.length - 1];
    if (typeof ack === 'function') (ack as Ack)({ ok: false, error: 'Rolig nå, du sender for mange klikk. Prøv igjen om et øyeblikk.' });
  });

  const ip = clientIp(s.request);
  dealerSocket(s, { table, me }); // AI-dealer

  s.on('table:create', (input: { settings: Partial<TableSettings>; hostName: string; code?: string }, ack: Ack<{ tableId: string; token: string }>) => guard(ack, () => {
    if (!allowCreate(ip)) throw new GameError('Du har prøvd å åpne for mange bord. Prøv igjen om en time.');
    if (!codeOk(input?.code)) throw new GameError('Feil kode for å åpne bord. Spør den som drifter serveren.');
    if (tables.size > 500) throw new GameError('Det er for mange åpne bord på serveren.');
    const settings = sanitizeSettings(input?.settings ?? {});
    const t = new Table(settings);
    register(t);
    const host = t.createPlayer(cleanName(input?.hostName), true);
    t.addLog('system', `${host.name} åpnet bordet.`);
    saveTable(t, true);
    return { tableId: t.id, token: host.token };
  }));

  s.on('demo:create', (input: { name?: string; bots?: number }, ack: Ack<{ tableId: string; token: string }>) => guard(ack, () => {
    // Demo tables get their own cap so they can never use up the room for real tables.
    if (tables.size > 500 || demoOwner.size >= MAX_DEMOS) throw new GameError('Det er for mange åpne bord på serveren.');
    let mine = 0;
    for (const owner of demoOwner.values()) if (owner === ip) mine++;
    if (mine >= MAX_DEMOS_PER_IP || !allowDemo(ip)) throw new GameError('Du har mange demobord åpne. Prøv igjen om litt.');
    const { table: t, hostToken } = createDemoTable(input?.name, input?.bots);
    register(t);
    demoOwner.set(t.id, ip);
    return { tableId: t.id, token: hostToken };
  }));

  s.on('table:join', (input: { tableId: string; token?: string; handoff?: string }, ack: Ack<{ token: string; keepCam: boolean } | undefined>) => guard(ack, () => {
    const t = tables.get(String(input?.tableId ?? ''));
    if (!t) throw new GameError('Fant ikke bordet. Det kan ha blitt stengt.');
    let handed: { token: string; keepCam: boolean } | undefined;
    let playerId = t.byToken(input?.token)?.id;
    if (input?.handoff) {
      const h = handoffs.get(String(input.handoff));
      handoffs.delete(String(input.handoff));
      const p = h && h.tableId === t.id && h.expires > Date.now() ? t.player(h.playerId) : undefined;
      if (!p) throw new GameError('QR-koden har utløpt. Lag en ny på den andre skjermen.');
      playerId = p.id;
      handed = { token: p.token, keepCam: h!.keepCam };
    }
    if (s.data.tableId && s.data.tableId !== t.id) {
      // Leave the old table like a disconnect would, so the seat there doesn't look connected forever.
      s.leave(s.data.tableId);
      release();
      s.data.playerId = undefined;
    }
    s.data.tableId = t.id;
    s.join(t.id);
    attach(t, playerId);
    // A demo table deals as soon as its visitor arrives.
    if (t.demo && t.status === 'waiting' && t.player(playerId)?.isHost) t.start(playerId!);
    s.emit('state', t.view(s.data.playerId ?? null));
    t.onChange();
    sendPeers(t);
    if (handed) {
      // Tell the player's other screens that this device has taken over.
      for (const sid of io.sockets.adapter.rooms.get(t.id) ?? []) {
        const o = io.sockets.sockets.get(sid) as S | undefined;
        if (o && o.id !== s.id && o.data.playerId === playerId) o.emit('handoff:done', { keepCam: handed.keepCam });
      }
    }
    return handed;
  }));

  s.on('handoff:create', (input: { keepCam?: boolean }, ack: Ack<{ code: string; expiresInMs: number }>) => guard(ack, () => {
    const { t, p } = me();
    const now = Date.now();
    for (const [k, h] of handoffs) if (h.expires <= now || (h.tableId === t.id && h.playerId === p.id)) handoffs.delete(k);
    if (handoffs.size > 2000) throw new GameError('Det er for mange aktive QR-koder. Prøv igjen om et minutt.');
    const code = randomBytes(16).toString('base64url');
    handoffs.set(code, { tableId: t.id, playerId: p.id, keepCam: !!input?.keepCam, expires: now + HANDOFF_MS });
    return { code, expiresInMs: HANDOFF_MS };
  }));

  s.on('seat:request', (input: { seat: number; name: string; buyIn: number }, ack: Ack<{ token: string }>) => guard(ack, () => {
    const t = table();
    let p = t.player(s.data.playerId);
    let created = false;
    if (!p) { p = t.createPlayer(input?.name); created = true; }
    try {
      t.requestSeat(p, Number(input?.seat), input?.name, Number(input?.buyIn));
    } catch (e) {
      if (created) t.players.splice(t.players.indexOf(p), 1);
      throw e;
    }
    if (created) { attach(t, p.id); t.onChange(); sendPeers(t); }
    return { token: p.token };
  }));

  s.on('seat:leave', (_: unknown, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.leaveSeat(p); }));
  s.on('seat:sitout', (v: boolean, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.setSittingOut(p, !!v); }));
  s.on('player:rename', (name: string, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.rename(p, name); }));
  s.on('player:rebuy', (amount: number, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.rebuy(p, Number(amount)); }));
  s.on('player:addon', (_: unknown, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.addOn(p); }));
  s.on('player:show', (_: unknown, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.show(p.id); }));
  s.on('player:rabbit', (handNumber: number, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.rabbitHunt(p.id, handNumber); }));
  s.on('player:media', (m: { camOn: boolean; micOn: boolean }, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.setMedia(p, m?.camOn, m?.micOn); }));

  s.on('sidebet:create', (input: {
    kind?: string; targetId?: string; otherId?: string | null; amount?: number;
    maxTakers?: number; windowSeconds?: number; autoOdds?: boolean;
    handsLimit?: number | null; flopProp?: string | null;
  }, ack: Ack) => guard(ack, () => {
    const { t, p } = me();
    return t.createSideBet(p.id, {
      kind: String(input?.kind ?? ''),
      targetId: input?.targetId ? String(input.targetId) : '',
      otherId: input?.otherId ? String(input.otherId) : null,
      amount: Number(input?.amount ?? 0),
      maxTakers: input?.maxTakers != null ? Number(input.maxTakers) : 1,
      windowSeconds: input?.windowSeconds != null ? Number(input.windowSeconds) : 60,
      autoOdds: input?.autoOdds !== false,
      handsLimit: input?.handsLimit != null ? Number(input.handsLimit) : null,
      flopProp: input?.flopProp ? String(input.flopProp) : null,
    });
  }));
  s.on('sidebet:take', (betId: string, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.takeSideBet(p.id, String(betId ?? '')); }));
  s.on('sidebet:decline', (betId: string, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.declineSideBet(p.id, String(betId ?? '')); }));
  s.on('sidebet:cancel', (betId: string, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.cancelSideBet(p.id, String(betId ?? '')); }));

  s.on('action', (a: { type: string; amount?: number }, ack: Ack) => guard(ack, () => {
    const { t, p } = me();
    t.act(p.id, String(a?.type), Number(a?.amount ?? 0));
  }));

  s.on('chat', (text: string, ack: Ack) => guard(ack, () => {
    const { t, p } = me();
    const msg = String(text ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300);
    if (!msg) return;
    t.addLog('chat', msg, p.name);
    t.onChange();
  }));

  // A bare emoji shows over your own seat; { emoji, to } throws it at another seated player.
  s.on('reaction', (input: unknown) => {
    const t = s.data.tableId ? tables.get(s.data.tableId) : undefined;
    const p = t?.player(s.data.playerId);
    const { emoji, to } = typeof input === 'object' && input ? input as { emoji?: unknown; to?: unknown } : { emoji: input, to: undefined };
    if (!t || p?.status !== 'seated' || !isReaction(emoji)) return;
    const target = to == null ? null : t.player(String(to));
    if (to != null && (target?.status !== 'seated' || target.id === p.id)) return;
    io.to(t.id).emit('reaction', { playerId: p.id, emoji, ...(target && { toId: target.id }) } satisfies SeatReactionEvent);
  });

  // host controls
  s.on('host:start', (_: unknown, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.start(p.id); }));
  s.on('host:pause', (_: unknown, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.pause(p.id); }));
  s.on('host:approve', (id: string, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.approve(p.id, id); }));
  s.on('host:reject', (id: string, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.reject(p.id, id); }));
  s.on('host:kick', (id: string, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.kick(p.id, id); }));
  s.on('host:stack', (a: { playerId: string; stack: number }, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.adjustStack(p.id, a?.playerId, Number(a?.stack)); }));
  s.on('host:level', (i: number, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.setLevel(p.id, Number(i)); }));
  s.on('host:claim', (_: unknown, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.claimHost(p.id); }));
  s.on('host:transfer', (id: string, ack: Ack) => guard(ack, () => { const { t, p } = me(); t.transferHost(p.id, id); }));
  s.on('host:settings', (input: Partial<TableSettings>, ack: Ack) => guard(ack, () => {
    const { t, p } = me();
    t.updateSettings(p.id, sanitizeSettings(input, t.settings));
  }));
  s.on('host:close', (_: unknown, ack: Ack) => guard(ack, () => {
    const { t, p } = me();
    if (!p.isHost) throw new GameError('Bare verten kan stenge bordet.');
    if (!t.demo) archiveResult(t);
    io.to(t.id).emit('table:closed');
    drop(t);
  }));

  /*
   * ICE servers. TURN credentials only go to sockets at a real table with someone else there to
   * connect to, shared per table (see turn.ts); demo tables and lone visitors get STUN only.
   */
  s.on('rtc:config', (_: unknown, ack: (res: unknown) => void) => {
    if (typeof ack !== 'function') return;
    const t = s.data.tableId ? tables.get(s.data.tableId) : undefined;
    const others = (io.sockets.adapter.rooms.get(t?.id ?? '')?.size ?? 0) > 1;
    const cfg = t && !t.demo && others ? rtcConfigFor(t.id) : Promise.resolve(stunOnly(t && !t.demo ? 60_000 : undefined));
    cfg.then((data) => ack({ ok: true, data }), () => ack({ ok: true, data: stunOnly(60_000) }));
  });

  // WebRTC signalling relay (only between sockets in the same table)
  s.on('rtc:signal', (msg: { to: string; data: unknown }) => {
    const target = io.sockets.sockets.get(String(msg?.to)) as S | undefined;
    // Spectators only receive video, so at least one side must be a player.
    if (!target || !s.data.tableId || target.data.tableId !== s.data.tableId || (!s.data.playerId && !target.data.playerId)) return;
    const data = sanitizeSignal(msg?.data);
    if (!data) return;
    target.emit('rtc:signal', { from: s.id, data });
  });

  s.on('disconnect', release);
});

const SIGNAL_TYPES = new Set(['offer', 'answer', 'pranswer', 'rollback']);
const MAX_SDP_LEN = 64 * 1024;
const MAX_CANDIDATE_LEN = 4096;

function sanitizeSignal(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  if (d.reset === true) return { reset: true };
  if (d.description && typeof d.description === 'object' && !Array.isArray(d.description)) {
    const desc = d.description as Record<string, unknown>;
    if (typeof desc.type !== 'string' || !SIGNAL_TYPES.has(desc.type)) return null;
    if (desc.sdp != null && (typeof desc.sdp !== 'string' || desc.sdp.length > MAX_SDP_LEN)) return null;
    return { description: desc.sdp != null ? { type: desc.type, sdp: desc.sdp } : { type: desc.type } };
  }
  if (d.candidate && typeof d.candidate === 'object' && !Array.isArray(d.candidate)) {
    const c = d.candidate as Record<string, unknown>;
    if (c.candidate != null && (typeof c.candidate !== 'string' || c.candidate.length > MAX_CANDIDATE_LEN)) return null;
    if (c.sdpMid != null && (typeof c.sdpMid !== 'string' || c.sdpMid.length > 256)) return null;
    if (c.sdpMLineIndex != null && (typeof c.sdpMLineIndex !== 'number' || !Number.isInteger(c.sdpMLineIndex) || c.sdpMLineIndex < 0 || c.sdpMLineIndex > 1000)) return null;
    if (c.usernameFragment != null && (typeof c.usernameFragment !== 'string' || c.usernameFragment.length > 256)) return null;
    return {
      candidate: {
        ...(c.candidate !== undefined && { candidate: c.candidate }),
        ...(c.sdpMid !== undefined && { sdpMid: c.sdpMid }),
        ...(c.sdpMLineIndex !== undefined && { sdpMLineIndex: c.sdpMLineIndex }),
        ...(c.usernameFragment !== undefined && { usernameFragment: c.usernameFragment }),
      },
    };
  }
  return null;
}

/* ---------------- loops & lifecycle ---------------- */

/** Demo tables are dropped once nobody has been looking at them for this long. */
const DEMO_EMPTY_MS = 10 * 60 * 1000;
/** Real tables where no hand was ever dealt are dropped once nobody has been looking at them for this long
 *  (long enough to open a table in the morning and share the link for the evening). */
const UNUSED_EMPTY_MS = 24 * HOUR;
const emptySince = new Map<string, number>();

function drop(t: Table) {
  stopBots(t);
  t.onChange = () => {};
  t.dispose();
  tables.delete(t.id);
  emptySince.delete(t.id);
  demoOwner.delete(t.id);
  forgetRtcConfig(t.id);
  dealerForget(t.id); // AI-dealer
  if (!t.demo) deleteTableFile(t.id);
}

setInterval(() => {
  const now = Date.now();
  for (const t of tables.values()) {
    t.tick();
    if (!t.demo && t.handNumber > 0) continue;
    if (io.sockets.adapter.rooms.get(t.id)?.size) { emptySince.delete(t.id); continue; }
    const since = emptySince.get(t.id) ?? now;
    emptySince.set(t.id, since);
    if (now - since > (t.demo ? DEMO_EMPTY_MS : UNUSED_EMPTY_MS)) drop(t);
  }
}, 1000);

const shutdown = () => {
  flushAll([...tables.values()].filter((t) => !t.demo));
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

startUsageWatch();
http.listen(PORT, () => console.log(`[poker] listening on :${PORT}${CLIENT_DIR ? '' : ' (no client build found, API only)'}`));
