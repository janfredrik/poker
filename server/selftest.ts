// Engine self-test: plays thousands of random hands and checks invariants.
import { deepStrictEqual, throws } from 'node:assert/strict';
process.env.POKER_FAST = '1';
process.env.DATA_DIR = process.env.DATA_DIR ?? '/tmp/poker-selftest';
const { Table } = await import('./table');
const { createDemoTable, driveBots, stopBots } = await import('./demo');
const { bestHand, madeHandName } = await import('./cards');
const { BUILT_IN_RULESETS } = await import('../shared/presets');
const { sideBetNets } = await import('../shared/sidebets');
const rs = (id: string) => BUILT_IN_RULESETS.find((r) => r.id === id)!;

let failures = 0;
const assert = (c: unknown, msg: string) => { if (!c) { failures++; console.error('FAIL:', msg); } };

// evaluator sanity
const cmp = (a: string, b: string) => bestHand(a.split(' ')).score - bestHand(b.split(' ')).score;
assert(cmp('As Ks Qs Js Ts 2d 3c', 'Ah Ad Ac As Kd 2c 3h') > 0, 'royal > quads');
assert(cmp('Ah 2d 3c 4s 5h Kd Qc', '2h 3d 4c 5s 6h Kd Qc') < 0, 'wheel < six-high straight');
assert(cmp('Kh Kd 7c 7s 2h 3d 9c', 'Kh Kd 7c 7s 2h 3d Ac') < 0, 'kicker counts in two pair');
assert(bestHand('Ah Kh Qh Jh Th'.split(' ')).name === 'Royal Flush', 'royal name');
assert(bestHand('9c 9d 9h 4s 4d'.split(' ')).name === 'Full House, Nines full of Fours', 'full house name');
assert(madeHandName('Qs Qd'.split(' ')) === 'Pair of Queens', 'pocket pair before the flop');
assert(madeHandName('7c As'.split(' ')) === 'Ace High', 'high card before the flop');
assert(madeHandName('Kh Td Kc 7s Th'.split(' ')) === 'Two Pair, Kings and Tens', 'two pair on the flop');
assert(madeHandName('Kh Td Kc 7s Th 2d 2c'.split(' ')) === 'Two Pair, Kings and Tens', 'best five on the river');
assert(madeHandName('Kh Td Kc'.split(' ')) === null, 'no name for an odd card count');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function allInShowdown(stacks: number[], holeCards: string[][], dealerSeat: number) {
  const t = new Table({ name: 'Showdown', maxSeats: 3, requireApproval: false, rules: rs('cash-10-20') });
  try {
    const players = stacks.map((stack, i) => {
      const p = t.createPlayer(['A', 'B', 'C'][i], i === 0);
      p.connections = 1;
      t.requestSeat(p, i + 1, p.name, stack);
      return p;
    });
    // Resume at the chosen button position to keep the seat order fixed.
    t.status = 'paused';
    t.lastDealerSeat = dealerSeat === 1 ? 3 : dealerSeat - 1;
    t.start(players[0].id);
    for (let i = 0; i < 100 && !t.hand; i++) await sleep(2);
    const h = t.hand!;
    deepStrictEqual(h.dealerSeat, dealerSeat);
    for (const p of h.players) p.hole = holeCards[p.seat - 1];
    // Cards are popped from the end. Board after burns: 2h 4s 7c 9h Jd.
    h.deck = ['Jd', '6d', '9h', '5d', '7c', '4s', '2h', '3d'];
    // Shove on the river so settlement is synchronous, before the next hand posts blinds.
    while (h.street !== 'river') {
      const actor = h.players[h.toAct!].id;
      t.act(actor, t.legal(actor)!.canCheck ? 'check' : 'call');
    }
    while (h.toAct != null) t.act(h.players[h.toAct].id, 'allin');
    deepStrictEqual(h.finished, true, 'all-in hand reached showdown');
    return {
      stacks: players.map(p => p.stack),
      wins: players.map(p => p.stats?.handsWon),
      awards: h.winners!.map(w => [t.player(w.playerId)!.name, w.amount]),
    };
  } finally {
    t.dispose();
  }
}

// A's aces win the 300 main pot. B's kings beat C's queens for the 400 side pot.
deepStrictEqual((await allInShowdown([100, 300, 300], [['As', 'Ad'], ['Ks', 'Kd'], ['Qs', 'Qd']], 1)).stacks,
  [300, 400, 0], 'main and side pots go to their respective winners');

// Dealer C ties A across the button. A receives the odd chip from the 303 pot.
deepStrictEqual((await allInShowdown([101, 101, 101], [['As', 'Ad'], ['Qs', 'Qd'], ['Ah', 'Ac']], 3)).stacks,
  [152, 0, 151], 'first tied winner left of the dealer receives the odd chip');

// B wins the only pot. The 600 A gets back was never called.
deepStrictEqual(await allInShowdown([1000, 400], [['Qs', 'Qd'], ['As', 'Ad']], 2),
  { stacks: [600, 800], wins: [0, 1], awards: [['B', 800]] });

// Check the fast runout scoring against the showdown evaluator, including board ties.
{
  const { allInEquity } = await import('./equity');
  const { shuffledDeck } = await import('./cards');
  for (let i = 0; i < 300; i++) {
    const deck = shuffledDeck();
    const board = deck.splice(0, 5);
    const players = Array.from({ length: 9 }, (_, j) => ({ id: String(j), hole: deck.splice(0, 2) }));
    const scores = players.map(p => bestHand([...board, ...p.hole]).score);
    const best = Math.max(...scores);
    const winners = scores.filter(s => s === best).length;
    const equity = allInEquity(players, board);
    players.forEach((p, j) => {
      const expected = scores[j] === best ? 100 / winners : 0;
      assert(Math.abs(equity[p.id] - expected) < 1e-9, 'equity agrees with showdown');
    });
  }
  const players = [{ id: 'a', hole: ['As', 'Ad'] }, { id: 'b', hole: ['Kc', 'Kd'] }];
  const turn = allInEquity(players, ['2h', '4s', '7c', '9h']);
  assert(Math.abs(turn.b - 100 * 2 / 44) < 1e-9, 'exactly two winning rivers for kings');
  const tie = allInEquity(players, ['9h', 'Th', 'Jh', 'Qh', 'Kh']);
  assert(tie.a === 50 && tie.b === 50, 'shared straight flush splits equity');
}

// A shove alone must not reveal equity. The last call starts the public runout.
{
  const rules = { ...rs('cash-10-20'), turnSeconds: 0 };
  const t = new Table({ name: 'equity', maxSeats: 3, requireApproval: false, rules });
  const ps = ['A', 'B', 'C'].map((name, i) => t.createPlayer(name, i === 0));
  ps.forEach((p, i) => { p.connections = 1; t.requestSeat(p, i + 1, p.name, 1000); });
  t.start(ps[0].id);
  while (!t.hand) await sleep(1);
  const h = t.hand;
  const actor = () => h.players[h.toAct!].id;
  const folded = actor();
  t.act(folded, 'fold');
  t.act(actor(), 'allin');
  assert(t.view(null).players.every(p => p.equity === null && p.shownCards === null), 'odds hidden with a decision pending');
  t.act(actor(), 'call');
  const boards = new Set<number>();
  const check = () => {
    const view = t.view(null);
    if (h.finished) return;
    boards.add(h.board.length);
    const live = view.players.filter(p => p.id !== folded);
    assert(live.every(p => p.equity != null && p.shownCards?.length === 2), 'public odds accompany exposed hands');
    assert(Math.abs(live.reduce((s, p) => s + (p.equity ?? 0), 0) - 100) < 1e-8, 'runout equities sum to 100');
    assert(view.players.find(p => p.id === folded)?.equity === null, 'folded seat has no equity');
    for (const p of live) assert(t.view(p.id).players.find(x => x.id === p.id)?.equity === p.equity, 'viewers share the same calculation');
  };
  check();
  for (const boardSize of [0, 3, 4, 5]) {
    t.onChange = () => {
      check();
      if (t.status === 'running' && h.board.length === boardSize && !h.finished) t.pause(ps[0].id);
    };
    if (boardSize === 0) t.pause(ps[0].id);
    else t.start(ps[0].id);
    for (let i = 0; i < 100 && t.status !== 'paused'; i++) await sleep(2);
    await sleep(10);
    deepStrictEqual([t.status, h.board.length, h.finished], ['paused', boardSize, false]);
  }
  t.onChange = check;
  t.start(ps[0].id);
  while (!h.finished) await sleep(1);
  // 5: the river lies face down for a moment, still with the odds from before it
  assert([...boards].join(',') === '0,3,4,5', 'odds published before each remaining street');
  assert(t.view(null).players.every(p => p.equity === null), 'showdown clears odds');
  t.dispose();
}

async function run(seed: number, nPlayers: number, rulesIdx: number) {
  const rules = BUILT_IN_RULESETS[rulesIdx];
  const t = new Table({ name: 'test', maxSeats: 9, requireApproval: false, rules: { ...rules, turnSeconds: 0 } });
  const players = Array.from({ length: nPlayers }, (_, i) => t.createPlayer(`P${i}`, i === 0));
  players.forEach((p, i) => { p.connections = 1; t.requestSeat(p, i + 1, `P${i}`, 1000 + i * 137); });
  const total = () => t.players.reduce((s, p) => s + p.stack, 0) + (t.hand && !t.hand.finished ? t.hand.players.reduce((s, x) => s + x.contrib, 0) : 0);
  const start = t.players.reduce((s, p) => s + p.buyIn, 0);
  t.start(players[0].id);
  let hands = 0, actions = 0;
  let rnd = seed;
  const rand = () => { rnd = (rnd * 1103515245 + 12345) % 2 ** 31; return rnd / 2 ** 31; };
  for (let guard = 0; guard < 20000 && hands < 300; guard++) {
    await sleep(0);
    const h = t.hand;
    if (!h) { for (let w = 0; w < 50 && !t.hand; w++) await sleep(2); if (!t.hand) break; continue; }
    if (h.finished) { await sleep(3); if (t.hand === h) { hands++; break; } hands++; continue; }
    if (h.toAct == null) { await sleep(2); continue; }
    const id = h.players[h.toAct].id;
    const legal = t.legal(id)!;
    assert(legal, 'legal exists for actor');
    const r = rand();
    try {
      if (r < 0.15) t.act(id, 'fold');
      else if (r < 0.55) t.act(id, legal.canCheck ? 'check' : 'call');
      else if (r < 0.9 && legal.canRaise) t.act(id, 'raise', legal.minRaiseTo + Math.floor(rand() * (legal.maxRaiseTo - legal.minRaiseTo + 1) * 0.3));
      else if (legal.canRaise) t.act(id, 'allin');
      else t.act(id, 'call');
      actions++;
    } catch (e) { assert(false, `action threw: ${(e as Error).message}`); break; }
    assert(total() === start, `chips conserved (hand ${h.number}): ${total()} vs ${start}`);
    if (total() !== start) break;
    for (const p of t.players) assert(p.stack >= 0, 'no negative stacks');
  }
  t.dispose();
  return { hands, actions, alive: t.players.filter((p) => p.stack > 0).length };
}

// clock: levels advance, the last level never ends; tournaments forfeit chips on leave
{
  const rules = { ...rs('home-tourney'), levels: rs('home-tourney').levels.slice(0, 3), breakEveryLevels: 0, levelMinutes: 1, turnSeconds: 0 };
  const t = new Table({ name: 'clock', maxSeats: 9, requireApproval: false, rules });
  const a = t.createPlayer('A', true), b = t.createPlayer('B');
  a.connections = b.connections = 1;
  t.requestSeat(a, 1, 'A', 0); t.requestSeat(b, 2, 'B', 0);
  t.start(a.id);
  const t0 = Date.now();
  t.tick(t0 + 61_000); assert(t.clock.levelIndex === 1, 'level 2 after 1 min');
  t.tick(t0 + 125_000); assert(t.clock.levelIndex === 2, 'level 3 after 2 min');
  t.tick(t0 + 10 * 3600_000); assert(t.clock.levelIndex === 2, 'final level never ends');
  assert(t.view(a.id).clock.final === true && t.view(a.id).clock.next === null, 'final level flagged');
  t.dispose();
  const t2 = new Table({ name: 'leave', maxSeats: 9, requireApproval: false, rules: { ...rules, levelMinutes: 15 } });
  const c = t2.createPlayer('C', true), d = t2.createPlayer('D'), e = t2.createPlayer('E');
  for (const [i, p] of [c, d, e].entries()) { p.connections = 1; t2.requestSeat(p, i + 1, p.name, 0); }
  t2.start(c.id);
  t2.pause(c.id);
  await sleep(5);
  const stack = d.stack;
  t2.leaveSeat(d);
  assert(d.cashOut === 0 && d.forfeited === stack, 'tournament leave forfeits stack');
  assert(t2.view(c.id).ledger.find((r) => r.playerId === d.id)!.net === -d.buyIn, 'ledger shows full loss');
  t2.dispose();
  const t3 = new Table({ name: 'cash', maxSeats: 9, requireApproval: false, rules: { ...rs('cash-10-20'), turnSeconds: 0 } });
  const f = t3.createPlayer('F', true), g = t3.createPlayer('G');
  f.connections = g.connections = 1;
  t3.requestSeat(f, 1, 'F', 2000); t3.requestSeat(g, 2, 'G', 2000);
  t3.start(f.id); t3.pause(f.id); await sleep(5);
  const gs = g.stack; t3.leaveSeat(g);
  assert(g.cashOut === gs && g.forfeited === 0, 'cash game leave cashes out');
  t3.dispose();
}

// Rabbit hunts use the same deck and burns as a normal flop, turn and river.
for (const boardSize of [0, 3, 4, 5]) {
  const rules = { ...rs('cash-10-20'), rabbitHunt: true };
  const t = new Table({ name: 'Rabbit hunt', maxSeats: 2, requireApproval: false, rules });
  const a = t.createPlayer('A', true), b = t.createPlayer('B');
  for (const [i, p] of [a, b].entries()) {
    p.connections = 1;
    t.requestSeat(p, i + 1, p.name, 2000);
  }
  t.start(a.id);
  for (let i = 0; i < 100 && !t.hand; i++) await sleep(2);
  const h = t.hand!;
  const upcoming = [...h.deck].reverse();
  const expectedBoard = [1, 2, 3, 5, 7].map((i) => upcoming[i]);
  throws(() => t.rabbitHunt(a.id, h.number), /ikke tilgjengelig/);
  while (h.board.length < boardSize) {
    const id = h.players[h.toAct!].id;
    t.act(id, t.legal(id)!.canCheck ? 'check' : 'call');
  }
  deepStrictEqual(h.board, expectedBoard.slice(0, boardSize));
  t.act(h.players[h.toAct!].id, 'fold');
  deepStrictEqual(t.view(null).hand!.rabbitCards, []);
  if (boardSize === 5) {
    throws(() => t.rabbitHunt(a.id, h.number), /ikke tilgjengelig/);
  } else {
    rules.rabbitHunt = false;
    throws(() => t.rabbitHunt(a.id, h.number), /ikke tilgjengelig/);
    rules.rabbitHunt = true;
    throws(() => t.rabbitHunt('spectator', h.number), /ikke tilgjengelig/);
    throws(() => t.rabbitHunt(a.id, h.number - 1), /ikke tilgjengelig/);
    const stacks = t.players.map((p) => p.stack);
    const winners = structuredClone(h.winners);
    assert(t.view(a.id).you.canRabbitHunt, 'participant can request rabbit hunt');
    t.rabbitHunt(a.id, h.number);
    t.rabbitHunt(b.id, h.number);
    const spectator = t.view(null);
    deepStrictEqual(spectator.hand!.rabbitCards, expectedBoard.slice(boardSize));
    deepStrictEqual(spectator.hand!.board, expectedBoard.slice(0, boardSize));
    deepStrictEqual(spectator.hand!.winners, winners);
    deepStrictEqual(t.players.map((p) => p.stack), stacks);
    assert(spectator.players.every((p) => !p.shownCards), 'rabbit hunt keeps hole cards private');
    assert(t.log.filter((e) => e.text.startsWith('Rabbit hunt')).length === 1, 'two requests reveal only once');
    const aHole = h.players.find((x) => x.id === a.id)!.hole;
    deepStrictEqual(t.view(a.id).you.madeHand, madeHandName([...aHole, ...expectedBoard]), 'made hand includes rabbit cards');
  }
  t.dispose();
}

// Completed hands feed the season stats. A forced blind, an uncalled raise and
// a split showdown exercise the distinctions amounts alone cannot reconstruct.
{
  for (const split of [false, true]) {
    const rules = { ...rs('cash-10-20'), turnSeconds: 0 };
    const t = new Table({ name: 'stats', maxSeats: 2, requireApproval: false, rules });
    const ps = ['A', 'B'].map((name, i) => t.createPlayer(name, i === 0));
    ps.forEach((p, i) => { p.connections = 1; t.requestSeat(p, i + 1, p.name, 2000); });
    t.start(ps[0].id);
    while (!t.hand) await sleep(1);
    const h = t.hand;
    const small = t.player(h.players[h.toAct!].id)!;
    const big = ps.find((p) => p !== small)!;
    t.act(small.id, 'raise', 100);
    const interrupted = Table.restore(structuredClone(t.snapshot()));
    assert(interrupted.players.every((p) => !p.stats?.hands), 'void hand is excluded from stats');
    interrupted.dispose();
    if (split) {
      // Both players play the royal flush on the board.
      h.deck = ['Ah', '2c', 'Kh', '3c', 'Qh', 'Jh', 'Th', '4c'];
      h.players[0].hole = ['2s', '3s'];
      h.players[1].hole = ['2d', '3d'];
      t.act(big.id, 'call');
      while (!h.finished) t.act(h.players[h.toAct!].id, 'check');
    } else {
      t.act(big.id, 'fold');
      deepStrictEqual(h.winners?.map(w => w.amount), [40], 'uncalled part of a raise is returned after a fold');
    }
    deepStrictEqual(small.stats, { hands: 1, vpipHands: 1, pfrHands: 1, showdownsWon: split ? 1 : 0, biggestPot: split ? 100 : 40, handsWon: 1, flopsSeen: split ? 1 : 0, showdowns: split ? 1 : 0, showdownsWonTracked: split ? 1 : 0, postflopAggr: 0, postflopCalls: 0 });
    deepStrictEqual(big.stats, { hands: 1, vpipHands: split ? 1 : 0, pfrHands: 0, showdownsWon: split ? 1 : 0, biggestPot: split ? 100 : 0, handsWon: split ? 1 : 0, flopsSeen: split ? 1 : 0, showdowns: split ? 1 : 0, showdownsWonTracked: split ? 1 : 0, postflopAggr: 0, postflopCalls: 0 });
    assert(t.view(null).players.find((p) => p.id === small.id)!.handsWon === 1, 'view shows hands won');
    const restored = Table.restore(structuredClone(t.snapshot()));
    deepStrictEqual(restored.players.map((p) => p.stats), ps.map((p) => p.stats));
    restored.dispose();
    t.dispose();
  }
}

// A bust credits the knockout to whoever won the pot, and showdowns keep each player's best hand.
{
  const t = new Table({ name: 'ko', maxSeats: 2, requireApproval: false, rules: { ...rs('cash-10-20'), turnSeconds: 0 } });
  const ps = ['A', 'B'].map((name, i) => t.createPlayer(name, i === 0));
  ps.forEach((p, i) => { p.connections = 1; t.requestSeat(p, i + 1, p.name, 2000); });
  t.start(ps[0].id);
  while (!t.hand) await sleep(1);
  const h = t.hand;
  const small = t.player(h.players[h.toAct!].id)!;
  const big = ps.find((p) => p !== small)!;
  // Board 2h 7d 9c Jd Ks: aces beat eight-high.
  h.deck = ['Ks', '3c', 'Jd', '4c', '9c', '7d', '2h', '5c'];
  h.players.find((x) => x.id === big.id)!.hole = ['As', 'Ad'];
  h.players.find((x) => x.id === small.id)!.hole = ['8s', '6h'];
  t.act(small.id, 'allin');
  t.act(big.id, 'call');
  while (!h.finished) await sleep(1);
  assert(small.stack === 0, 'loser is busted');
  deepStrictEqual(big.knockouts, [small.id]);
  assert(!small.knockouts?.length, 'the busted player gets no knockout');
  assert(big.bestHand?.name === madeHandName(['As', 'Ad', '2h', '7d', '9c', 'Jd', 'Ks']) && small.bestHand != null, 'best hands are kept');
  const restored = Table.restore(structuredClone(t.snapshot()));
  deepStrictEqual(restored.player(big.id)!.knockouts, [small.id]);
  deepStrictEqual(restored.player(big.id)!.bestHand, big.bestHand);
  restored.dispose();
  t.dispose();
}

// payouts: buy-ins to 1st, rebuys rotate over 3 places
{
  const { payoutAmounts } = await import('../shared/presets');
  const pr = { enabled: true, currency: 'kr', buyIn: 300, rebuy: 300, addOn: 300, places: 3 };
  const a0 = payoutAmounts(5, [], pr);
  assert(a0[0] === 1500 && a0[1] === 0 && a0[2] === 0, 'no rebuys: winner takes all');
  const a4 = payoutAmounts(5, ['rebuy', 'rebuy', 'rebuy', 'rebuy'], pr);
  assert(a4[0] === 2100 && a4[1] === 300 && a4[2] === 300, `4 rebuys rotate: ${a4}`);
  const a6 = payoutAmounts(6, Array(6).fill('rebuy'), pr);
  assert(a6[0] === 2400 && a6[1] === 600 && a6[2] === 600, `6 rebuys rotate: ${a6}`);
}

// a full tournament ends with places 1..n and a winner
{
  const rules = { ...rs('friday-300'), turnSeconds: 0, rebuy: { ...rs('friday-300').rebuy, enabled: false } };
  const t = new Table({ name: 'tour', maxSeats: 9, requireApproval: false, rules });
  const ps = [0, 1, 2, 3].map((i) => t.createPlayer(`T${i}`, i === 0));
  ps.forEach((p, i) => { p.connections = 1; t.requestSeat(p, i + 1, p.name, 0); });
  t.start(ps[0].id);
  for (let g = 0; g < 20000 && t.status !== 'finished'; g++) {
    await sleep(0);
    const h = t.hand;
    if (!h || h.finished || h.toAct == null) { await sleep(1); continue; }
    const id = h.players[h.toAct].id;
    t.act(id, 'allin');
  }
  assert(t.status === 'finished', 'tournament finishes');
  const places = ps.map((p) => p.place).sort();
  assert(JSON.stringify(places) === '[1,2,3,4]', `places assigned: ${places}`);
  const res = t.view(ps[0].id).results!;
  assert(res.pool === 1200 && res.places[0].prize === 1200 && res.places[0].playerId === ps.find((p) => p.place === 1)!.id, 'winner gets the pool');
  const { formatResults } = await import('../client/src/lib/results');
  const [winner, second, third, fourth] = [...ps].sort((a, b) => a.place! - b.place!);
  t.leaveSeat(fourth);
  fourth.connections = 0;
  const view = t.view(winner.id);
  const summary = formatResults(view);
  for (const p of [second, third, fourth]) {
    assert(summary.includes(`${p.name} betaler meg (${winner.name}) 300 kr`), 'each loser pays the winner, including departed players');
  }
  assert(!formatResults(t.view(null)).includes('betaler meg'), 'spectator copy names the recipients');
  assert(!formatResults({ ...view, results: null }).includes('Oppgjør'), 'standings only with payouts off');
  // Net amounts +200, +100, -300 and 0 require a split payment.
  const split = formatResults({ ...view, results: { ...res,
    paid: { [winner.id]: 300, [second.id]: 300, [third.id]: 300, [fourth.id]: 0 },
    pool: 900, places: res.places.map((p, i) => ({ ...p, prize: [500, 400, 0][i] })),
  } });
  assert(split.includes(`${third.name} betaler meg (${winner.name}) 200 kr\n${third.name} betaler ${second.name} 100 kr`), 'split payment settles both net winners');
  assert(split.split(' betaler ').length === 3, 'break-even players owe nothing');
  const { rankedResults, playStyle, seasonStandings, statRates } = await import('../shared/results');
  const rows = rankedResults(view);
  deepStrictEqual(rows.map((p) => p.net), [900, -300, -300, -300]);
  const night = { id: t.id, name: 'Friday', finishedAt: t.finishedAt!, year: 2026, currency: 'kr', players: rows };
  const player = rows[0];
  const stats = { hands: 10, vpipHands: 3, pfrHands: 2, showdownsWon: 1, biggestPot: 800 };
  const season = seasonStandings([
    { ...night, players: [{ ...player, stats }] },
    { ...night, id: 'rematch', players: [{ ...player, name: player.name.toLowerCase(), place: 2, net: -300, rebuys: 2, addOn: true,
      stats: { hands: 2, vpipHands: 2, pfrHands: 1, showdownsWon: 1, biggestPot: 100 } }] },
  ]);
  assert(season.length === 1 && season[0].games === 2 && season[0].wins === 1 && season[0].net === 600, 'season aggregates across tables by name');
  assert(season[0].rebuys === 2 && season[0].addOns === 1, 'season sums rebuys and add-ons, treating unrecorded nights as none');
  const deepStats = { hands: 20, vpipHands: 6, pfrHands: 4, showdownsWon: 3, biggestPot: 500, handsWon: 5,
    flopsSeen: 8, showdowns: 4, showdownsWonTracked: 2, postflopAggr: 6, postflopCalls: 3 };
  const mixed = seasonStandings([{ ...night, players: [{ ...player, stats }] }, { ...night, id: 'deep', players: [{ ...player, stats: deepStats }] }])[0];
  const r = statRates(mixed.stats);
  assert(r.wtsd === 0.5 && r.wsd === 0.5 && r.af === 2, 'showdown and aggression rates count only nights that recorded them');
  assert(statRates(stats).wtsd === null && statRates(stats).af === null, 'older nights have no showdown or aggression rates');
  const style = (vpipHands: number, postflopAggr?: number, hands = 100) =>
    playStyle({ hands, vpipHands, pfrHands: 0, showdownsWon: 0, biggestPot: 0, postflopAggr, postflopCalls: postflopAggr == null ? undefined : 10 });
  assert(style(24, 21) === 'Tight, aggressiv' && style(25, 20) === 'Løs, balansert' && style(59, 10) === 'Løs, balansert' && style(60, 9) === 'Veldig løs, passiv', 'play style boundaries');
  assert(style(60) === 'Veldig løs' && style(0, 5) === null && style(20, 5, 39) === null, 'play style without AF, VPIP or enough hands');
  deepStrictEqual(season[0].stats, { hands: 12, vpipHands: 5, pfrHands: 3, showdownsWon: 2, biggestPot: 800, handsWon: 0 });
  t.dispose();
}

// Pausing mid-hand freezes the acting player's clock; resuming continues where it stopped.
{
  const { GameError } = await import('./table');
  const t = new Table({ name: 'pause', maxSeats: 3, requireApproval: false, rules: { ...rs('cash-10-20'), turnSeconds: 30 } });
  const ps = ['A', 'B', 'C'].map((name, i) => t.createPlayer(name, i === 0));
  ps.forEach((p, i) => { p.connections = 1; p.awaySince = null; t.requestSeat(p, i + 1, p.name, 1000); });
  t.start(ps[0].id);
  while (!t.hand || t.hand.toAct == null) await sleep(1);
  const h = t.hand;
  const actor = h.players[h.toAct!].id;
  t.pause(ps[0].id);
  const v = t.view(actor);
  assert(v.hand!.turnEndsAt === null && v.hand!.frozenMs! > 29_000, 'paused turn clock is frozen');
  assert(v.you.legal === null, 'no actions offered while paused');
  throws(() => t.act(actor, 'fold'), GameError, 'cannot act while paused');
  await sleep(30);
  t.start(ps[0].id);
  const left = t.hand!.turnEndsAt! - Date.now();
  assert(t.hand === h && h.players[h.toAct!].id === actor && left > 29_000 && left <= v.hand!.frozenMs!, 'resume keeps the same turn and time left');
  t.act(actor, 'call');
  assert(h.players.find((x) => x.id === actor)!.acted, 'can act after resume');

  // A player who has been gone a while is checked/folded almost at once instead of stalling the table.
  const next = h.players[h.toAct!];
  const away = t.player(next.id)!;
  away.connections = 0; away.awaySince = Date.now() - 60_000;
  t.connectionChanged(away);
  assert(t.view(null).players.find((p) => p.id === away.id)!.connected === false, 'disconnected player shown as disconnected');
  await sleep(20);
  assert(next.acted || next.folded || t.hand !== h, 'long-gone player times out quickly');

  // The others may take over as host once the host has been disconnected for a minute.
  const [host, other] = ps;
  host.connections = 0; host.awaySince = Date.now() - 5_000;
  assert(!t.canClaimHost(other.id), 'cannot claim host right after they drop');
  throws(() => t.claimHost(other.id), GameError);
  host.awaySince = Date.now() - 61_000;
  assert(t.view(other.id).you.canClaimHost && !t.view(host.id).you.canClaimHost, 'claim offered to the others only');
  t.claimHost(other.id);
  assert(other.isHost && !host.isHost, 'host taken over');
  t.dispose();
}

// Demo tables: bots play every hand themselves, rebuy when broke, and chips are conserved.
{
  const { createDemoTable, driveBots } = await import('./demo');
  const { table: t } = createDemoTable('Jani', 4);
  assert(t.demo && t.players.filter((p) => p.bot).length === 4, 'demo seats four bots');
  assert(t.players.every((p) => p.status === 'seated'), 'everyone is seated');
  // let a bot stand in for the visitor too
  const host = t.players.find((p) => p.isHost)!;
  host.bot = true; host.connections = 1;
  t.onChange = () => driveBots(t);
  t.start(host.id);
  for (let i = 0; i < 3000 && t.handNumber < 30; i++) await sleep(1);
  assert(t.handNumber >= 30, `bots keep dealing hands (got ${t.handNumber})`);
  const inPlay = t.players.reduce((s, p) => s + p.stack, 0) + (t.hand && !t.hand.finished ? t.hand.players.reduce((s, x) => s + x.contrib, 0) : 0);
  assert(inPlay === t.players.reduce((s, p) => s + p.buyIn, 0), 'demo chips conserved');
  assert(t.view(null).players.filter((p) => p.bot).length === 5, 'view marks bots');
  t.status = 'paused';
  t.dispose();
}

// Cloudflare TURN: credentials, port-53 filtering, fallback, usage periods and alert thresholds
{
  process.env.CF_TURN_KEY_ID = 'k'.repeat(32);
  process.env.CF_TURN_API_TOKEN = 'secret-token';
  const turn = await import('./turn');
  const realFetch = globalThis.fetch;
  let sent: { url: string; init?: RequestInit } | undefined;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent = { url: String(url), init };
    return new Response(JSON.stringify({ iceServers: [
      { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] },
      { urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turn:turn.cloudflare.com:53?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'], username: 'u', credential: 'c' },
    ] }), { status: 201 });
  }) as typeof fetch;
  const cfg = await turn.rtcConfig();
  assert(sent?.url.endsWith(`/v1/turn/keys/${'k'.repeat(32)}/credentials/generate-ice-servers`), 'turn: calls generate-ice-servers');
  assert((sent?.init?.headers as Record<string, string>).Authorization === 'Bearer secret-token', 'turn: bearer token');
  assert(JSON.parse(String(sent?.init?.body)).ttl === 4 * 3600, 'turn: 4 h ttl');
  const urls = cfg.iceServers.flatMap((x) => x.urls);
  assert(urls.length === 3 && !urls.some((u) => u.includes(':53')), 'turn: port 53 dropped');
  assert(cfg.iceServers[1].username === 'u' && cfg.iceServers[1].credential === 'c', 'turn: credentials passed through');
  assert(!!cfg.expiresAt && Math.abs(cfg.expiresAt - Date.now() - 4 * 3600_000) < 5000, 'turn: expiresAt');
  let mints = 0;
  const countingFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => { mints++; return countingFetch(url, init); }) as typeof fetch;
  const a1 = await turn.rtcConfigFor('table-a');
  const a2 = await turn.rtcConfigFor('table-a');
  await turn.rtcConfigFor('table-b');
  assert(mints === 2 && a1 === a2 && !!a1.iceServers[1]?.username, 'turn: one shared credential per table');
  turn.forgetRtcConfig('table-a');
  await turn.rtcConfigFor('table-a');
  assert(mints === 3, 'turn: a closed table gets a fresh credential');
  globalThis.fetch = (async () => new Response('nope', { status: 500 })) as unknown as typeof fetch;
  const fallback = await turn.rtcConfig();
  assert(fallback.iceServers.length === 1 && !fallback.iceServers[0].username, 'turn: STUN-only fallback on API error');
  assert(!!fallback.expiresAt && fallback.expiresAt - 3600_000 - Date.now() <= 5 * 60_000 + 1000, 'turn: fallback asks clients to retry soon');
  globalThis.fetch = realFetch;

  assert(turn.periodStart(new Date('2026-11-15T12:00:00Z'), 1) === '2026-11-01', 'turn: period from the 1st');
  assert(turn.periodStart(new Date('2026-11-15T12:00:00Z'), 20) === '2026-10-20', 'turn: period before billing day');
  assert(turn.periodStart(new Date('2026-01-05T00:00:00Z'), 10) === '2025-12-10', 'turn: period across new year');
  assert(turn.periodStart(new Date('2026-11-20T00:00:00Z'), 20) === '2026-11-20', 'turn: period on billing day');
  const G = 1e9;
  deepStrictEqual(turn.newThresholds(400 * G, 1000 * G, [], [50, 80, 95]), []);
  deepStrictEqual(turn.newThresholds(820 * G, 1000 * G, [], [50, 80, 95]), [50, 80]);
  deepStrictEqual(turn.newThresholds(820 * G, 1000 * G, [50], [50, 80, 95]), [80]);
  deepStrictEqual(turn.newThresholds(1000 * G, 1000 * G, [50, 80, 95], [50, 80, 95]), [100]);
  deepStrictEqual(turn.newThresholds(1200 * G, 1000 * G, [50, 80, 95, 100], [50, 80, 95]), []);
}

// AI-dealer: events from the log, a context with no hidden cards, toggle rules, nothing called without keys
{
  const dealer = await import('./dealer');
  const { parseEvents, speakableName } = await import('./dealer/events');
  const { buildContext, publicView } = await import('./dealer/context');
  const { dealerAvailable } = await import('./dealer/config');
  const keys = { OPENROUTER_API_KEY: 'or-key', ELEVENLABS_API_KEY: 'el-key', ELEVENLABS_VOICE_ID: 'voice', AZURE_SPEECH_KEY: 'az', AZURE_SPEECH_REGION: 'norwayeast' };
  const setKeys = (on: boolean) => { for (const [k, v] of Object.entries(keys)) { if (on) process.env[k] = v; else delete process.env[k]; } };
  const realFetch = globalThis.fetch;
  const fetched: { url: string; body: string }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    fetched.push({ url: String(url), body: typeof init?.body === 'string' ? init.body : '' });
    if (String(url).includes('openrouter')) return new Response(JSON.stringify({ choices: [{ message: { content: 'Der røk den. «Pent» spilt likevel. Tredje setning skal bort.' } }] }));
    return new Response(new Uint8Array([0xff, 0xf3, 1, 2]), { headers: { 'Content-Type': 'audio/mpeg' } });
  }) as typeof fetch;
  const said: { text: string; audioUrl: string | null }[] = [];
  dealer.mountDealer({ get: () => {} } as never, { to: () => ({ emit: (_e: string, m: { text: string; audioUrl: string | null }) => { said.push(m); } }) } as never);

  const holes = [['As', 'Ad'], ['Ks', 'Kd'], ['Qs', 'Qd']];
  const hidden = (text: string, shown: Set<string>) => holes.flat().filter((c) => !shown.has(c) && new RegExp(`\\b${c}\\b`).test(text));
  async function dealerHand(withDealer: boolean) {
    const t = new Table({ name: 'Dealer', maxSeats: 3, requireApproval: false, rules: rs('cash-10-20'), dealer: withDealer });
    t.onChange = () => dealer.dealerOnChange(t);
    const ps = [100, 300, 300].map((stack, i) => {
      const p = t.createPlayer(['Ada', 'Bo', 'Cy'][i], i === 0);
      p.connections = 1;
      t.requestSeat(p, i + 1, p.name, stack);
      return p;
    });
    t.status = 'paused';
    t.lastDealerSeat = 3;
    t.start(ps[0].id);
    for (let i = 0; i < 100 && !t.hand; i++) await sleep(2);
    const h = t.hand!;
    for (const hp of h.players) hp.hole = holes[t.player(hp.id)!.seat! - 1];
    h.deck = ['Jd', '6d', '9h', '5d', '7c', '4s', '2h', '3d'];
    const leaks: string[] = [];
    while (h.street !== 'river') {
      leaks.push(...hidden(buildContext(publicView(t)), new Set()));
      const actor = h.players[h.toAct!].id;
      t.act(actor, t.legal(actor)!.canCheck ? 'check' : 'call');
    }
    while (h.toAct != null) {
      leaks.push(...hidden(buildContext(publicView(t)), new Set()));
      t.act(h.players[h.toAct].id, 'allin');
    }
    const shown = new Set(publicView(t).players.flatMap((p) => p.shownCards ?? []));
    leaks.push(...hidden(buildContext(publicView(t)), shown));
    return { t, leaks };
  }

  setKeys(false);
  assert(!dealerAvailable(), 'dealer: off without keys');
  const off = await dealerHand(true);
  await sleep(30);
  assert(fetched.length === 0 && said.length === 0, 'dealer: nothing is called without keys');
  assert(off.leaks.length === 0, `dealer: context never holds hidden hole cards (${off.leaks.join(' ')})`);
  const kinds = parseEvents(off.t.log).map((e) => e.kind);
  const expected = ['hand', 'flop', 'turn', 'river', 'all-in', 'showdown', 'utslått'];
  let at = 0;
  for (const k of kinds) if (k === expected[at]) at++;
  assert(at === expected.length, `dealer: a full hand gives the expected events (got ${kinds.join(', ')})`);
  off.t.dispose();
  const more = parseEvents([
    { t: 0, kind: 'hand', text: 'Ola vinner 1 200 med Two Pair, Kings and Tens' },
    { t: 0, kind: 'hand', text: 'Ola vinner 300' },
    { t: 0, kind: 'system', text: 'Nivå 2 · nye blinds 20/40.' },
    { t: 0, kind: 'system', text: 'Kari ender på 3. plass.' },
    { t: 0, kind: 'system', text: 'Ola vinner turneringen!' },
    { t: 0, kind: 'chat', text: 'Ola vinner turneringen!', by: 'Per' },
  ]);
  deepStrictEqual(more.map((e) => e.kind), ['showdown', 'nivå', 'plass', 'seier'], 'dealer: tournament events and separators');
  deepStrictEqual(parseEvents([{ t: 0, kind: 'system', text: 'Kari Nordmann setter seg i sete 4 med 1 000 chips.' }]), [{ kind: 'velkommen', name: 'Kari Nordmann' }], 'dealer: sitting down is a welcome');
  for (const [raw, want] of [['Kari', 'Kari'], ['Jan-Fredrik', 'Jan-Fredrik'], ['Øyvind Ås', 'Øyvind Ås'], ['OLA', 'Ola'], ["O'Neil", "O'Neil"],
    ['xX_sniper_Xx', null], ['Ola99', null], ['🃏', null], ['Q', null], ['Brrrt', null], ['Xkcdq', null], ['Jan F', null], ['a b c d', null]] as const) {
    assert(speakableName(raw) === want, `dealer: speakable name ${raw} → ${want} (got ${speakableName(raw)})`);
  }

  setKeys(true);
  assert(dealerAvailable(), 'dealer: on with keys');
  const on = await dealerHand(true);
  for (let i = 0; i < 100 && !said.length; i++) await sleep(5);
  const brainCall = fetched.find((f) => f.url.includes('openrouter'));
  assert(!!brainCall && said.length === 1, 'dealer: a big moment gets one fresh line');
  assert(said[0]?.text === 'Der røk den. Pent spilt likevel.', `dealer: line trimmed to two sentences (${said[0]?.text})`);
  assert(!!said[0]?.audioUrl?.startsWith('/api/dealer/audio/'), 'dealer: line comes with audio');
  assert(fetched.some((f) => f.url.includes('elevenlabs') && JSON.parse(f.body).model_id === 'eleven_v4_turbo'), 'dealer: fresh line uses the live voice model');
  assert(fetched.filter((f) => f.url.includes('elevenlabs')).every((f) => JSON.parse(f.body).language_code === 'no'), 'dealer: ElevenLabs is told to speak Norwegian');
  {
    const { freshAudio } = await import('./dealer/tts');
    process.env.DEALER_VOICE = 'azure';
    const n = fetched.length;
    const id = await freshAudio('Kari & Ola <3');
    const call = fetched.slice(n).find((f) => f.url.includes('norwayeast.tts.speech.microsoft.com'));
    assert(!!id && !!call && call.body.includes('nb-NO-PernilleNeural') && call.body.includes('Kari &#38; Ola &#60;3'), 'dealer: DEALER_VOICE=azure speaks with an escaped Norwegian Azure voice');
    delete process.env.ELEVENLABS_API_KEY;
    delete process.env.DEALER_VOICE;
    assert(dealerAvailable(), 'dealer: Azure alone is enough for her voice');
    process.env.ELEVENLABS_API_KEY = keys.ELEVENLABS_API_KEY;
  }
  on.t.dispose();
  // welcome by name when someone sits down, once, or just "Velkommen til bordet" for odd names
  {
    const t = new Table({ name: 'Velkommen', maxSeats: 4, requireApproval: false, rules: rs('cash-10-20'), dealer: true });
    t.onChange = () => dealer.dealerOnChange(t);
    t.addLog('system', 'Bordet er åpnet.');
    t.onChange();
    said.length = 0;
    const seat = async (name: string, s: number) => {
      const p = t.createPlayer(name);
      p.connections = 1;
      t.requestSeat(p, s, name, 1000);
      for (let i = 0; i < 100 && !said.length; i++) await sleep(5);
      const line = said.shift()?.text;
      await sleep(20);
      return line;
    };
    const ada = await seat('Ada', 1);
    assert(ada === 'Velkommen til bordet, Ada.', `dealer: welcomes by name (${ada})`);
    const odd = await seat('xX_sniper_Xx', 2);
    assert(odd === 'Velkommen til bordet.', `dealer: odd names get the plain welcome (${odd})`);
    t.dispose();
    dealer.dealerForget(t.id);
  }
  const quiet = await dealerHand(false);
  const before = fetched.length;
  await sleep(30);
  assert(fetched.length === before, 'dealer: a table without the dealer stays quiet');
  quiet.t.dispose();

  // dealer:toggle: host only, before the start, never on demo tables
  const t = new Table({ name: 'Toggle', maxSeats: 3, requireApproval: false, rules: rs('cash-10-20') });
  const host = t.createPlayer('Vert', true);
  const guest = t.createPlayer('Gjest');
  for (const [i, p] of [host, guest].entries()) { p.connections = 1; t.requestSeat(p, i + 1, p.name, 1000); }
  const handlers = new Map<string, (input: unknown, ack: (r: { ok: boolean }) => void) => void>();
  let who = guest;
  dealer.dealerSocket({ on: (e: string, fn: never) => { handlers.set(e, fn); } } as never, { table: () => t, me: () => ({ t, p: who }) });
  const toggle = (v: boolean) => new Promise<{ ok: boolean }>((res) => handlers.get('dealer:toggle')!(v, res));
  assert(!(await toggle(true)).ok && !t.settings.dealer, 'dealer: guests cannot switch her on');
  who = host;
  t.demo = true;
  assert(!(await toggle(true)).ok && !t.settings.dealer, 'dealer: never on a demo table');
  t.demo = false;
  assert((await toggle(true)).ok && t.settings.dealer === true, 'dealer: the host switches her on before the start');
  // push-to-talk: speech-to-text, then an answer to the whole table
  globalThis.fetch = (async (url: string) => {
    if (String(url).includes('stt.speech.microsoft.com')) return new Response(JSON.stringify({ RecognitionStatus: 'Success', DisplayText: 'Hvem leder?' }));
    if (String(url).includes('openrouter')) return new Response(JSON.stringify({ choices: [{ message: { content: 'Ingen ennå.' } }] }));
    return new Response(new Uint8Array([1, 2, 3]));
  }) as typeof fetch;
  const wav = Buffer.alloc(4000); wav.write('RIFF', 0);
  const ask = (audio: unknown) => new Promise<{ ok: boolean; data?: { heard: string } }>((res) => handlers.get('dealer:ask')!(audio, res as never));
  said.length = 0;
  const heard = await ask(wav);
  assert(heard.ok && heard.data?.heard === 'Hvem leder?', 'dealer: hears what the player said');
  for (let i = 0; i < 100 && !said.length; i++) await sleep(5);
  assert((said[0] as { replyTo?: { name: string } })?.replyTo?.name === 'Vert' && said[0]?.text === 'Ingen ennå.', 'dealer: answers the player at the table');
  assert(!(await ask(wav)).ok, 'dealer: one question per player per 10 s');
  assert(!(await ask(Buffer.alloc(4000))).ok, 'dealer: rejects audio that is not WAV');
  t.start(host.id);
  assert(!(await toggle(false)).ok && t.settings.dealer === true, 'dealer: no switching after the start');
  t.status = 'paused';
  t.dispose();
  dealer.dealerForget(t.id);
  setKeys(false);
  globalThis.fetch = realFetch;
}

// Someone leaving mid-hand keeps the turn order, and the winner gets no knockout for them.
{
  const t = new Table({ name: 'Leave', maxSeats: 9, requireApproval: false, rules: rs('cash-10-20') });
  const ps = ['A', 'B', 'C', 'D'].map((n, i) => { const p = t.createPlayer(n, i === 0); p.connections = 1; t.requestSeat(p, i + 1, n, 1000); return p; });
  t.start(ps[0].id);
  for (let i = 0; i < 200 && !t.hand; i++) await sleep(2);
  const h = t.hand!;
  const actor = h.players[h.toAct!].id;
  const leaver = ps.find((p) => p.id !== actor && h.players.find((x) => x.id === p.id))!;
  t.leaveSeat(leaver);
  deepStrictEqual(h.players[h.toAct!].id, actor, 'leaving the seat does not skip the player to act');
  while (!h.finished) { const id = h.players[h.toAct!].id; t.act(id, 'fold'); }
  assert(ps.every((p) => !(p.knockouts ?? []).includes(leaver.id)), 'leaving the seat is not a knockout');
  t.dispose();
}

// Side bets: creation, self-sabotage guards, expiry, all-in lock, automatic resolution & persistence.
{
  const rules = structuredClone(rs('friday-300'));
  rules.rebuy.enabled = false;
  const t = new Table({ name: 'Sidebets', maxSeats: 9, requireApproval: false, rules });
  const ps = ['Ada', 'Bo', 'Cid', 'Dag'].map((n, i) => {
    const p = t.createPlayer(n, i === 0);
    p.connections = 1;
    t.requestSeat(p, i + 1, n, rules.startingStack);
    return p;
  });
  const [ada, bo, cid, dag] = ps;
  throws(() => t.createSideBet(ada.id, { kind: 'winner', targetId: ada.id, amount: 100 }), 'sidebet: blocked before start');
  t.start(ada.id);
  for (let i = 0; i < 200 && !t.hand; i++) await sleep(2);

  // Self-sabotage guards
  throws(() => t.createSideBet(ada.id, { kind: 'next_out', targetId: ada.id, amount: 50 }), 'sidebet: cannot bet self next_out');
  throws(() => t.createSideBet(ada.id, { kind: 'last_longer', targetId: bo.id, otherId: ada.id, amount: 50 }), 'sidebet: cannot bet self loses duel');

  // Create winner bet with 2 takers and 30s window
  const wBet = t.createSideBet(ada.id, { kind: 'winner', targetId: ada.id, amount: 100, maxTakers: 2, windowSeconds: 30 });
  assert(wBet.windowMs === 30_000 && wBet.maxTakers === 2, 'sidebet: stores custom window and maxTakers');
  throws(() => t.takeSideBet(ada.id, wBet.id), 'sidebet: creator cannot take own bet');
  t.takeSideBet(bo.id, wBet.id);
  t.takeSideBet(cid.id, wBet.id);
  assert(t.sideBets.find((b) => b.id === wBet.id)?.status === 'locked', 'sidebet: auto-locks when full');

  // Target cannot bet against themselves on winner or last_longer
  const dBet = t.createSideBet(ada.id, { kind: 'last_longer', targetId: bo.id, otherId: cid.id, amount: 50, maxTakers: 2, windowSeconds: 45 });
  throws(() => t.takeSideBet(bo.id, dBet.id), 'sidebet: target cannot bet against self in duel');
  t.takeSideBet(dag.id, dBet.id);

  // Next out bet + expiry of an unaccepted bet
  const nBet = t.createSideBet(ada.id, { kind: 'next_out', targetId: cid.id, amount: 75, maxTakers: 1, windowSeconds: 60 });
  t.takeSideBet(bo.id, nBet.id);
  const expBet = t.createSideBet(bo.id, { kind: 'winner', targetId: bo.id, amount: 50, maxTakers: 1, windowSeconds: 15 });
  t.tick(expBet.expiresAt + 1);
  assert(t.sideBets.find((b) => b.id === expBet.id)?.status === 'void', 'sidebet: unaccepted bet voids on expiry');
  assert(t.sideBets.find((b) => b.id === dBet.id)?.status === 'open', 'sidebet: longer window stays open');
  t.tick(dBet.expiresAt + 1);
  assert(t.sideBets.find((b) => b.id === dBet.id)?.status === 'locked', 'sidebet: partially taken bet locks on expiry');

  // An offer about to expire is held for the player to act, but not for ever, and not once ignored
  {
    const actor = ps.find((p) => t.legal(p.id))!;
    const from = ps.find((p) => p !== actor)!;
    const offer = () => {
      t.createSideBet(from.id, { kind: 'winner', targetId: from.id, amount: 10, windowSeconds: 30 });
      return t.sideBets[t.sideBets.length - 1];
    };
    const held = offer();
    const ignored = offer();
    t.declineSideBet(actor.id, ignored.id);
    const start = held.createdAt;
    t.tick(start + 29_000);
    assert(held.expiresAt === start + 49_000, 'sidebet: held open while it is your turn');
    assert(ignored.expiresAt === ignored.createdAt + 30_000, 'sidebet: not held for someone who ignored it');
    for (let s = 30; s <= 90; s++) t.tick(start + s * 1000);
    assert(held.status === 'void', 'sidebet: hold is capped at a minute');
  }

  // Snapshot & restore keeps sideBets intact
  const restored = Table.restore(t.snapshot());
  assert(restored.sideBets.length === t.sideBets.length, 'sidebet: survives snapshot/restore');
  restored.dispose();

  // Eliminate Cid -> resolves next_out (Ada wins +75 from Bo) and last_longer Bo > Cid (Ada wins +50 from Dag)
  t.leaveSeat(cid);
  const nAfter = t.sideBets.find((b) => b.id === nBet.id)!;
  const dAfter = t.sideBets.find((b) => b.id === dBet.id)!;
  assert(nAfter.status === 'settled' && nAfter.creatorWon === true, 'sidebet: next_out resolves when target busts first');
  assert(dAfter.status === 'settled' && dAfter.creatorWon === true, 'sidebet: last_longer resolves when other busts first');

  // Eliminate Ada -> winner bet on Ada resolves immediately as creator lost (-200)
  t.leaveSeat(ada);
  const wAfter = t.sideBets.find((b) => b.id === wBet.id)!;
  assert(wAfter.status === 'settled' && wAfter.creatorWon === false, 'sidebet: winner bet resolves when target is eliminated');
  t.dispose();
}

// Auto-odds, 10..1000 bounds, and new side bet kinds (hands_to_out, next_rebuy, bounty, flop_prop)
{
  const rules = structuredClone(rs('friday-300'));
  rules.rebuy.enabled = true;
  rules.rebuy.untilLevel = 1;
  rules.rebuy.untilMinutes = 0;
  rules.rebuy.maxStackToRebuy = rules.startingStack * 2;
  const t = new Table({ name: 'Sidebets+', maxSeats: 9, requireApproval: false, rules });
  const ps = ['Ada', 'Bo', 'Cid', 'Dag'].map((name, i) => {
    const p = t.createPlayer(name, i === 0);
    p.connections = 1;
    t.requestSeat(p, i + 1, name, rules.startingStack);
    return p;
  });
  const [ada, bo, cid, dag] = ps;
  t.start(ada.id);
  for (let i = 0; i < 200 && !t.hand; i++) await sleep(2);

  // Stake bounds 10..1000
  throws(() => t.createSideBet(ada.id, { kind: 'winner', targetId: ada.id, amount: 9 }), 'sidebet: rejects below 10');
  throws(() => t.createSideBet(ada.id, { kind: 'winner', targetId: ada.id, amount: 1001 }), 'sidebet: rejects above 1000');

  // Non-finite maxTakers / windowSeconds fall back to defaults instead of storing NaN
  const nanBet = t.createSideBet(ada.id, { kind: 'winner', targetId: ada.id, amount: 50, maxTakers: Number.NaN, windowSeconds: Number.NaN });
  assert(nanBet.maxTakers === 1 && nanBet.windowMs === 60_000 && Number.isFinite(nanBet.expiresAt), 'sidebet: NaN maxTakers/windowSeconds fall back to finite defaults');
  t.cancelSideBet(ada.id, nanBet.id);

  // setLevel rejects NaN without corrupting clock.levelIndex
  const prevLevel = t.clock.levelIndex;
  throws(() => t.setLevel(ada.id, Number.NaN), 'setLevel: rejects NaN');
  assert(t.clock.levelIndex === prevLevel && t.view(null).clock.levelIndex === prevLevel, 'setLevel: clock remains valid after NaN');

  // Auto-odds default vs 1:1
  const auto = t.createSideBet(ada.id, { kind: 'winner', targetId: ada.id, amount: 100 });
  assert((auto.takerAmount ?? 0) > 100 && (auto.odds ?? 0) > 2, 'sidebet: auto-odds gives underdog > 1:1');
  const even = t.createSideBet(ada.id, { kind: 'winner', targetId: ada.id, amount: 100, autoOdds: false });
  assert(even.takerAmount === 100 && even.odds === 2, 'sidebet: autoOdds=false gives 1:1');
  t.cancelSideBet(ada.id, auto.id);
  t.cancelSideBet(ada.id, even.id);

  // Asymmetric net calculation always sums to 0
  const nets = sideBetNets([
    { status: 'settled', creatorId: ada.id, amount: 100, takerAmount: 300, takers: [{ playerId: bo.id, name: 'Bo' }, { playerId: cid.id, name: 'Cid' }], creatorWon: true },
  ]);
  assert(nets[ada.id] === 600 && nets[bo.id] === -300 && nets[cid.id] === -300, 'sidebet: asymmetric nets settle cleanly');

  // next_rebuy: self-target blocked, settles when someone rebuys
  throws(() => t.createSideBet(ada.id, { kind: 'next_rebuy', targetId: ada.id, amount: 50 }), 'sidebet: cannot bet self next_rebuy');
  const rbBet = t.createSideBet(ada.id, { kind: 'next_rebuy', targetId: bo.id, amount: 50 });
  t.takeSideBet(cid.id, rbBet.id);
  // Fold current hand so Bo is not in a live hand and can rebuy
  while (t.hand && !t.hand.finished) {
    const actor = t.players.find((p) => t.legal(p.id))!;
    t.act(actor.id, 'fold');
  }
  t.rebuy(bo, rules.rebuy.amount);
  const rbAfter = t.sideBets.find((b) => b.id === rbBet.id)!;
  assert(rbAfter.status === 'settled' && rbAfter.creatorWon === true, 'sidebet: next_rebuy settles on rebuy');

  // next_rebuy voids when rebuy window closes
  const rbVoid = t.createSideBet(ada.id, { kind: 'next_rebuy', targetId: cid.id, amount: 50 });
  t.takeSideBet(bo.id, rbVoid.id);
  t.setLevel(ada.id, 1); // level 2 > untilLevel (1)
  t.tick(Date.now());
  assert(t.sideBets.find((b) => b.id === rbVoid.id)?.status === 'void', 'sidebet: next_rebuy voids when rebuy closes');

  // bounty: target cannot bet against themselves
  const bBet = t.createSideBet(ada.id, { kind: 'bounty', targetId: bo.id, amount: 50 });
  throws(() => t.takeSideBet(bo.id, bBet.id), 'sidebet: bounty target cannot take bet against self');
  t.cancelSideBet(ada.id, bBet.id);

  // hands_to_out: a bust counts at once even when the player can rebuy; only then is nobody eliminated yet
  {
    t.setLevel(ada.id, 0);
    for (let i = 0; i < 200 && (!t.hand || t.hand.finished); i++) await sleep(2);
    const b = t.createSideBet(ada.id, { kind: 'hands_to_out', amount: 50, handsLimit: 5 });
    t.takeSideBet(cid.id, b.id);
    const stack = bo.stack;
    t.act(t.players.find((p) => t.legal(p.id))!.id, 'fold');
    const hp = t.hand!.players.find((x) => x.id === bo.id)!;
    hp.folded = true; bo.stack = 0;
    while (t.hand && !t.hand.finished) t.act(t.players.find((p) => t.legal(p.id))!.id, 'fold');
    const s = t.sideBets.find((x) => x.id === b.id)!;
    assert(bo.place == null && s.status === 'settled' && s.creatorWon === true, 'sidebet: hands_to_out wins on a bust that can still rebuy');
    bo.stack = stack;
  }

  // bounty: a bust during the rebuy period settles, to the right player, once the rebuys close
  {
    t.setLevel(ada.id, 0);
    const late = t.createSideBet(ada.id, { kind: 'bounty', targetId: bo.id, amount: 50 });
    t.takeSideBet(cid.id, late.id);
    const rb = t.createSideBet(ada.id, { kind: 'next_rebuy', targetId: bo.id, amount: 50 });
    dag.stack = 0;
    dag.bustedBy = [bo.id];
    throws(() => t.takeSideBet(dag.id, rb.id), 'sidebet: a busted player cannot bet on the next rebuy');
    t.setLevel(ada.id, 1);
    t.tick(Date.now());
    const s = t.sideBets.find((b) => b.id === late.id)!;
    assert(dag.place === 4 && s.status === 'settled' && s.creatorWon === true, 'sidebet: bounty settles when a late elimination becomes final');
  }

  // auto-odds count the chips already in the pot
  {
    for (let i = 0; i < 200 && (!t.hand || t.hand.finished); i++) await sleep(2);
    const odds = () => {
      const b = t.createSideBet(ada.id, { kind: 'winner', targetId: bo.id, amount: 100 });
      t.cancelSideBet(ada.id, b.id);
      return b.takerAmount;
    };
    const before = odds();
    const hp = t.hand!.players.find((x) => x.id === bo.id)!;
    const moved = Math.floor(bo.stack / 2);
    bo.stack -= moved; hp.contrib += moved;
    assert(odds() === before, 'sidebet: auto-odds count chips in the pot');
    bo.stack += moved; hp.contrib -= moved;
  }

  // hands_to_out: settles as loss when N hands finish without elimination
  const hBet = t.createSideBet(ada.id, { kind: 'hands_to_out', amount: 50, handsLimit: 2 });
  t.takeSideBet(cid.id, hBet.id);
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 200 && (!t.hand || t.hand.finished); i++) await sleep(2);
    while (t.hand && !t.hand.finished) {
      const actor = t.players.find((p) => t.legal(p.id))!;
      t.act(actor.id, 'fold');
    }
  }
  const hAfter = t.sideBets.find((b) => b.id === hBet.id)!;
  assert(hAfter.status === 'settled' && hAfter.creatorWon === false, 'sidebet: hands_to_out loses when limit passes without bust');
  t.dispose();

  // flop_prop works in cash games and settles on the next hand's flop (never the current hand)
  const cashRules = structuredClone(BUILT_IN_RULESETS.find((r) => r.levelMinutes === 0)!);
  const ct = new Table({ name: 'CashFlop', maxSeats: 9, requireApproval: false, rules: cashRules });
  const c1 = ct.createPlayer('Ada', true); c1.connections = 1; ct.requestSeat(c1, 1, 'Ada', cashRules.startingStack);
  const c2 = ct.createPlayer('Bo', false); c2.connections = 1; ct.requestSeat(c2, 2, 'Bo', cashRules.startingStack);
  ct.start(c1.id);
  for (let i = 0; i < 200 && !ct.hand; i++) await sleep(2);
  throws(() => ct.createSideBet(c1.id, { kind: 'winner', targetId: c1.id, amount: 50 }), 'sidebet: tourney-only kind blocked in cash game');
  const fBet = ct.createSideBet(c1.id, { kind: 'flop_prop', flopProp: 'red', amount: 100 });
  assert(fBet.takerAmount === 100 && fBet.odds === 2, 'sidebet: red flop prop is 2.0x (1:1)');
  const mono = ct.createSideBet(c1.id, { kind: 'flop_prop', flopProp: 'monochrome', amount: 100 });
  assert(mono.takerAmount === 1830 && mono.odds === 19.3, 'sidebet: flop bets pay the true odds, above the 10x cap');
  ct.cancelSideBet(c1.id, mono.id);
  ct.takeSideBet(c2.id, fBet.id);
  // Reach flop on CURRENT hand -> should NOT settle fBet
  while (ct.hand && !ct.hand.finished && ct.hand.street === 'preflop') {
    const actor = ct.players.find((p) => ct.legal(p.id))!;
    ct.act(actor.id, 'call');
  }
  assert(ct.sideBets.find((b) => b.id === fBet.id)?.status === 'locked', 'sidebet: flop_prop ignores current hand flop');
  // Finish current hand and reach flop on NEXT hand -> must settle fBet
  while (ct.hand && !ct.hand.finished) {
    const actor = ct.players.find((p) => ct.legal(p.id))!;
    ct.act(actor.id, 'fold');
  }
  for (let i = 0; i < 200 && (!ct.hand || ct.hand.finished); i++) await sleep(2);
  while (ct.hand && !ct.hand.finished && ct.hand.street === 'preflop') {
    const actor = ct.players.find((p) => ct.legal(p.id))!;
    ct.act(actor.id, 'call');
  }
  const fAfter = ct.sideBets.find((b) => b.id === fBet.id)!;
  assert(fAfter.status === 'settled' && fAfter.reason?.startsWith('Flopp: '), 'sidebet: flop_prop settles on next hand flop');
  ct.dispose();
}

// Rebuy countdown when the limit is a level: starts on that level, includes the break after it, and ends at 0.
{
  const base = BUILT_IN_RULESETS.find((r) => r.rebuy.untilLevel > 0)!;
  const rules = { ...structuredClone(base), levelMinutes: 15, breakEveryLevels: 2, breakMinutes: 5 };
  rules.rebuy.untilLevel = 2;
  rules.rebuy.untilMinutes = 0;
  const t = new Table({ name: 'Rebuy', maxSeats: 9, requireApproval: false, rules });
  const left = () => t.view(null).clock.rebuyEndsInMs;
  assert(left() === null, 'rebuy clock: none before the start');
  t.status = 'running';
  assert(left() === null, 'rebuy clock: none on an earlier level');
  t.clock.levelIndex = 1;
  assert(left() === 20 * 60000, `rebuy clock: last level plus its break: ${left()}`);
  t.clock.onBreak = true;
  assert(left() === 5 * 60000, `rebuy clock: the break itself: ${left()}`);
  t.clock.onBreak = false;
  t.clock.levelIndex = 2;
  assert(left() === 0, 'rebuy clock: over after the level');
  t.dispose();
}

// stopBots cancels pending bot timers on a dropped demo table.
{
  const { table: dt } = createDemoTable('Ada', 2);
  let changes = 0;
  dt.onChange = () => { changes++; driveBots(dt); };
  const host = dt.players.find((p) => p.isHost)!;
  dt.start(host.id);
  for (let i = 0; i < 200 && !dt.hand; i++) await sleep(2);
  stopBots(dt);
  dt.onChange = () => {};
  dt.dispose();
  const handNo = dt.hand?.number;
  const actions = dt.log.length;
  await sleep(30);
  assert(dt.hand?.number === handNo && dt.log.length === actions, 'demo: stopBots prevents further bot actions after drop');
}

let totalHands = 0;
for (let i = 0; i < 400; i++) {
  const r = await run(i + 1, 2 + (i % 8), i % BUILT_IN_RULESETS.length);
  totalHands += r.hands;
}
console.log(`${totalHands} hands simulated, ${failures} failures`);
process.exit(failures ? 1 : 0);
export {};
