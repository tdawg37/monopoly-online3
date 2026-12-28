const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const B = require('./public/board.js');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static(path.join(__dirname, 'public')));

const COLORS = ['#e74c3c', '#3498db', '#2ecc71', '#f1c40f', '#9b59b6', '#e67e22'];
const AUCTION_MS = 15000;   // time each player gets for their turn to bid or pass
const rooms = new Map();
// Rent challenges (double or nothing). CHALLENGE_SPEED < 1 speeds up delays for testing.
const CH_SCALE = Number(process.env.CHALLENGE_SPEED || 1);
const CH = { SPIN: 1600, REVEAL: 3000, TIE: 1900, TURN: 15000 };
const CH_TYPES = ['rps', 'coin', 'dice', 'quickdraw', 'math', 'mash', 'balloon', 'meter', 'memory', 'timer'];
const CH_LIVE = ['mash', 'balloon'];   // games with live tap counts
const MAX_TAPS_PER_SEC = 15;
const msc = (x) => Math.round(x * CH_SCALE);
const rand = (n) => Math.floor(Math.random() * n);

// ---------- helpers ----------
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const newCode = () => { let c; do { c = crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 5); } while (rooms.has(c)); return c; };
const isOwnable = (i) => ['property', 'rail', 'utility'].includes(B.SPACES[i].type);
const groupIdx = (g) => B.SPACES.map((s, i) => (s.group === g ? i : -1)).filter((i) => i >= 0);
const player = (room, id) => room.players.find((p) => p.id === id);
const current = (room) => room.players[room.turn];
const active = (room) => room.players.filter((p) => !p.bankrupt);
const name = (room, id) => (id ? (player(room, id) || {}).name : 'the Bank');

function log(room, msg) {
  room.log.push({ t: Date.now(), msg });
  if (room.log.length > 200) room.log.shift();
}

function ownsGroup(room, pid, g) {
  return groupIdx(g).every((i) => room.props[i] && room.props[i].owner === pid);
}

// Move money. from/to null = bank. Debtor may go negative and must raise funds.
function pay(room, fromId, toId, amount) {
  if (amount <= 0) return;
  if (fromId) {
    const f = player(room, fromId);
    f.cash -= amount;
    if (f.cash < 0) f.creditor = toId || null;
  }
  if (toId) player(room, toId).cash += amount;
}

function rentFor(room, idx, diceSum, opts = {}) {
  const s = B.SPACES[idx], pr = room.props[idx];
  if (!pr || pr.mortgaged) return 0;
  if (s.type === 'property') {
    if (pr.houses > 0) return s.rent[pr.houses];
    return s.rent[0] * (ownsGroup(room, pr.owner, s.group) ? 2 : 1);
  }
  if (s.type === 'rail') {
    const n = [5, 15, 25, 35].filter((i) => room.props[i] && room.props[i].owner === pr.owner).length;
    return 25 * Math.pow(2, n - 1) * (opts.railMult || 1);
  }
  if (s.type === 'utility') {
    if (opts.utilMult) return diceSum * opts.utilMult;
    const both = [12, 28].every((i) => room.props[i] && room.props[i].owner === pr.owner);
    return diceSum * (both ? 10 : 4);
  }
  return 0;
}

// ---------- movement / landing ----------
function sendToJail(room, p) {
  p.pos = 10; p.inJail = true; p.jailTurns = 0;
  room.rollAgain = false;
  log(room, `${p.name} goes to Jail.`);
}

function moveBy(room, p, steps) {
  const np = (p.pos + steps + 40) % 40;
  if (steps > 0 && p.pos + steps >= 40) { p.cash += B.GO_SALARY; log(room, `${p.name} passes GO and collects $${B.GO_SALARY}.`); }
  p.pos = np;
  land(room, p);
}

function moveTo(room, p, target, opts = {}) {
  if (target < p.pos) { p.cash += B.GO_SALARY; log(room, `${p.name} passes GO and collects $${B.GO_SALARY}.`); }
  p.pos = target;
  land(room, p, opts);
}

function land(room, p, opts = {}) {
  const s = B.SPACES[p.pos];
  log(room, `${p.name} lands on ${s.name}.`);
  if (isOwnable(p.pos)) {
    const pr = room.props[p.pos];
    if (!pr) { room.phase = 'buy'; return; }
    if (pr.owner === p.id) return;
    if (pr.mortgaged) { log(room, `${s.name} is mortgaged — no rent.`); return; }
    const rent = rentFor(room, p.pos, room.dice[0] + room.dice[1], opts);
    const ownerP = player(room, pr.owner);
    if (room.settings.challenges && rent > 0 && current(room).id === p.id && ownerP && !ownerP.bankrupt) {
      room.pendingRent = { payer: p.id, owner: pr.owner, amount: rent, prop: p.pos };
      room.phase = 'rent';
      log(room, `${p.name} owes $${rent} rent to ${ownerP.name}.`);
      return;
    }
    pay(room, p.id, pr.owner, rent);
    log(room, `${p.name} pays $${rent} rent to ${name(room, pr.owner)}.`);
  } else if (s.type === 'tax') {
    pay(room, p.id, null, s.amount);
    log(room, `${p.name} pays $${s.amount} ${s.name}.`);
  } else if (s.type === 'gotojail') {
    sendToJail(room, p);
  } else if (s.type === 'fortune' || s.type === 'community') {
    drawCard(room, p, s.type);
  }
}

function drawCard(room, p, deckName) {
  const deck = room.decks[deckName];
  if (!deck.length) {
    const src = deckName === 'fortune' ? B.FORTUNE : B.COMMUNITY;
    const held = room.players.reduce((n, q) => n + q.jailCards.filter((c) => c === deckName).length, 0);
    let pile = shuffle(src.map((_, i) => i));
    // keep held jail cards out of the reshuffled pile
    let toRemove = held;
    pile = pile.filter((i) => !(src[i].kind === 'jailCard' && toRemove-- > 0));
    room.decks[deckName] = pile;
  }
  const idx = room.decks[deckName].shift();
  const card = (deckName === 'fortune' ? B.FORTUNE : B.COMMUNITY)[idx];
  room.lastCard = { deck: deckName === 'fortune' ? 'Chance' : 'Community Chest', text: card.text, player: p.name, t: Date.now() };
  log(room, `${p.name} draws ${room.lastCard.deck}: “${card.text}”`);
  const others = active(room).filter((q) => q.id !== p.id);
  switch (card.kind) {
    case 'moveTo': moveTo(room, p, card.to); break;
    case 'collect': p.cash += card.amount; break;
    case 'pay': pay(room, p.id, null, card.amount); break;
    case 'jailCard': p.jailCards.push(deckName); break;
    case 'jail': sendToJail(room, p); break;
    case 'back': moveBy(room, p, -card.amount); break;
    case 'payEach': others.forEach((q) => pay(room, p.id, q.id, card.amount)); break;
    case 'collectEach': others.forEach((q) => pay(room, q.id, p.id, card.amount)); break;
    case 'repairs': {
      let cost = 0;
      Object.values(room.props).forEach((pr) => { if (pr.owner === p.id) cost += pr.houses === 5 ? card.hotel : pr.houses * card.house; });
      pay(room, p.id, null, cost);
      log(room, `${p.name} pays $${cost} for repairs.`);
      break;
    }
    case 'nearestRail': {
      const t = [5, 15, 25, 35].find((i) => i > p.pos) ?? 5;
      moveTo(room, p, t, { railMult: 2 }); break;
    }
    case 'nearestUtility': {
      const t = [12, 28].find((i) => i > p.pos) ?? 12;
      moveTo(room, p, t, { utilMult: 10 }); break;
    }
  }
}

function afterMove(room) {
  if (['buy', 'auction', 'rent', 'challenge', 'over'].includes(room.phase)) return;
  const p = current(room);
  room.phase = room.rollAgain && !p.inJail && !p.bankrupt ? 'roll' : 'done';
}

// ---------- auction ----------
// Turn-based: players bid one at a time around the table, starting with the player who declined.
function startAuction(room, idx) {
  room.phase = 'auction';
  const n = room.players.length;
  const order = [];
  for (let k = 0; k < n; k++) { const q = room.players[(room.turn + k) % n]; if (!q.bankrupt) order.push(q.id); }
  room.auction = { prop: idx, bid: 0, bidder: null, passed: [], order, turn: order[0], deadline: 0 };
  log(room, `Auction started for ${B.SPACES[idx].name}.`);
  armAuctionTimer(room);
}

function armAuctionTimer(room) {
  clearTimeout(room.auctionTimer);
  room.auction.deadline = Date.now() + AUCTION_MS;
  room.auctionTimer = setTimeout(() => {
    const a = room.auction;
    if (!a) return;
    if (!a.passed.includes(a.turn)) a.passed.push(a.turn);
    log(room, `${name(room, a.turn)} ran out of time and passes.`);
    auctionAdvance(room);
    broadcast(room);
  }, AUCTION_MS);
}

const auctionLive = (room, a) => a.order.filter((id) => { const q = player(room, id); return q && !q.bankrupt && !a.passed.includes(id); });

// ends the auction if it is decided; returns true when it ended
function checkAuction(room) {
  const a = room.auction, live = auctionLive(room, a);
  if (live.length === 0 || (live.length === 1 && a.bidder === live[0])) { endAuction(room); return true; }
  return false;
}

// hand the turn to the next player still in (never the current high bidder)
function auctionAdvance(room) {
  const a = room.auction;
  if (checkAuction(room)) return;
  const live = auctionLive(room, a), i = a.order.indexOf(a.turn);
  for (let k = 1; k <= a.order.length; k++) {
    const id = a.order[(i + k) % a.order.length];
    if (live.includes(id) && id !== a.bidder) { a.turn = id; armAuctionTimer(room); return; }
  }
  endAuction(room);
}

function endAuction(room) {
  const a = room.auction;
  clearTimeout(room.auctionTimer);
  const s = B.SPACES[a.prop];
  if (a.bidder) {
    pay(room, a.bidder, null, a.bid);
    room.props[a.prop] = { owner: a.bidder, houses: 0, mortgaged: false };
    log(room, `${name(room, a.bidder)} wins ${s.name} for $${a.bid}.`);
  } else log(room, `No bids — ${s.name} stays with the bank.`);
  room.auction = null;
  room.phase = 'auction-done';
  afterMove(room);
}

// ---------- rent challenges ----------
function startChallenge(room) {
  const r = room.pendingRent;
  room.phase = 'challenge';
  room.challenge = { id: crypto.randomBytes(3).toString('hex'), type: process.env.CHALLENGE_TYPE || CH_TYPES[rand(CH_TYPES.length)], payer: r.payer, owner: r.owner, amount: r.amount, prop: r.prop, round: 0 };
  log(room, `⚔️ ${name(room, r.payer)} challenges ${name(room, r.owner)} — double or nothing!`);
  newRound(room, msc(CH.SPIN));
}

function newRound(room, delay) {
  const c = room.challenge;
  c.round++; c.picks = {}; c.result = null; c.lock = {}; c.live = null; c.endAt = null;
  c.startsAt = Date.now() + delay;
  c.goAt = c.startsAt + msc(1500);              // 3-2-1 countdown for the action games
  c.deadline = c.startsAt + msc(CH.TURN);
  if (c.type === 'quickdraw') { c.goAt = c.startsAt + msc(2000 + Math.random() * 3000); c.deadline = c.goAt + msc(6000); }
  if (CH_LIVE.includes(c.type)) {
    c.live = { payer: { n: 0, popped: false }, owner: { n: 0, popped: false } };
    c.endAt = c.goAt + msc(c.type === 'mash' ? 5000 : 6000);
    c.deadline = c.endAt;
    if (c.type === 'balloon') c.secret = { payer: 20 + rand(22), owner: 20 + rand(22) };
  }
  if (c.type === 'meter') c.deadline = c.goAt + msc(8000);
  if (c.type === 'timer') c.deadline = c.goAt + msc(12000);
  if (c.type === 'memory') { c.seq = Array.from({ length: 5 }, () => 'LURD'[rand(4)]).join(''); c.deadline = c.goAt + msc(20000); }
  if (c.type === 'math') {
    const a = 3 + rand(10), b = 3 + rand(10), d = 2 + rand(40);
    c.question = `${a} × ${b} + ${d}`; c.answer = a * b + d;
  }
  armCh(room, c.deadline - Date.now(), () => (CH_LIVE.includes(c.type) ? judgeLive(room) : chTimeout(room)));
}

function judgeLive(room) {
  const c = room.challenge, a = c.live.payer, b = c.live.owner;
  if (c.type === 'mash') return judge(room, a.n === b.n ? 'tie' : a.n > b.n ? 'payer' : 'owner', `${a.n} taps vs ${b.n} taps`);
  const d = (x) => (x.popped ? 'POP!' : `${x.n} pumps`);
  if (a.popped && b.popped) return judge(room, 'tie', 'Both balloons popped!');
  if (a.popped || b.popped) return judge(room, a.popped ? 'owner' : 'payer', `${d(a)} vs ${d(b)}`);
  judge(room, a.n === b.n ? 'tie' : a.n > b.n ? 'payer' : 'owner', `${d(a)} vs ${d(b)}`);
}

// rapid taps for mash/balloon arrive here in small batches, without a full state broadcast
function chTap(room, pid, n) {
  const c = room.challenge;
  if (!c || room.phase !== 'challenge' || c.result || !CH_LIVE.includes(c.type)) return false;
  const role = pid === c.payer ? 'payer' : pid === c.owner ? 'owner' : null;
  const now = Date.now();
  if (!role || now < c.goAt || now > c.endAt + 250) return false;
  const L = c.live[role];
  if (L.popped) return false;
  const cap = Math.ceil(((now - c.goAt) / 1000) * MAX_TAPS_PER_SEC / CH_SCALE) + 3;
  L.n = Math.min(L.n + Math.max(0, Math.min(8, Math.floor(Number(n) || 0))), cap);
  if (c.type === 'balloon' && L.n >= c.secret[role]) L.popped = true;
  return true;
}

function armCh(room, wait, fn) {
  clearTimeout(room.chTimer);
  room.chTimer = setTimeout(() => { if (room.challenge) { fn(); broadcast(room); } }, Math.max(0, wait));
}

function chTimeout(room) {
  const c = room.challenge;
  if (c.result) return;
  const need = c.type === 'coin' ? ['payer'] : ['payer', 'owner'];
  const acted = need.filter((r) => ['rps', 'dice', 'meter', 'timer'].includes(c.type) && c.picks[r] !== undefined);
  judge(room, need.length === 2 && acted.length === 1 ? acted[0] : 'void', 'Time ran out.');
}

function judge(room, winner, detail) {
  const c = room.challenge;
  if (winner === 'tie' && c.round >= 3) { winner = 'void'; detail += ' — still tied after 3 rounds'; }
  c.result = { winner, detail };
  if (winner === 'tie') armCh(room, msc(CH.TIE), () => newRound(room, 0));
  else armCh(room, msc(CH.REVEAL), () => finishChallenge(room));
}

function finishChallenge(room) {
  const c = room.challenge, w = c.result.winner;
  const pn = name(room, c.payer), on = name(room, c.owner);
  if (w === 'payer') log(room, `🎉 ${pn} wins the challenge — no rent!`);
  else if (w === 'owner') { pay(room, c.payer, c.owner, c.amount * 2); log(room, `💸 ${on} wins the challenge — ${pn} pays double: $${c.amount * 2}.`); }
  else { pay(room, c.payer, c.owner, c.amount); log(room, `Challenge called off — ${pn} pays the normal $${c.amount}.`); }
  clearTimeout(room.chTimer);
  room.challenge = null; room.pendingRent = null;
  room.phase = 'paid'; afterMove(room);
}

function chMove(room, pid, value) {
  const c = room.challenge;
  assert(room.phase === 'challenge' && c, 'No challenge right now.');
  const role = pid === c.payer ? 'payer' : pid === c.owner ? 'owner' : null;
  assert(role, "You're not in this challenge.");
  assert(!c.result, 'This round is over.');
  assert(Date.now() >= c.startsAt, 'Not yet!');
  const other = role === 'payer' ? 'owner' : 'payer';
  const who = name(room, pid);
  switch (c.type) {
    case 'rps': {
      assert(['rock', 'paper', 'scissors'].includes(value), 'Pick rock, paper or scissors.');
      assert(c.picks[role] === undefined, 'Already locked in.');
      c.picks[role] = value;
      if (c.picks.payer && c.picks.owner) {
        const a = c.picks.payer, b = c.picks.owner, beats = { rock: 'scissors', paper: 'rock', scissors: 'paper' };
        judge(room, a === b ? 'tie' : beats[a] === b ? 'payer' : 'owner', `${a} vs ${b}`);
      }
      break;
    }
    case 'coin': {
      assert(role === 'payer', 'Only the challenger calls the coin.');
      assert(['heads', 'tails'].includes(value), 'Call heads or tails.');
      const flip = Math.random() < 0.5 ? 'heads' : 'tails';
      c.picks = { payer: value, flip };
      judge(room, flip === value ? 'payer' : 'owner', `Called ${value} — landed ${flip}`);
      break;
    }
    case 'dice': {
      assert(c.picks[role] === undefined, 'Already rolled.');
      c.picks[role] = 1 + rand(6);
      if (c.picks.payer && c.picks.owner) judge(room, c.picks.payer === c.picks.owner ? 'tie' : c.picks.payer > c.picks.owner ? 'payer' : 'owner', `${c.picks.payer} vs ${c.picks.owner}`);
      break;
    }
    case 'quickdraw': {
      if (Date.now() < c.goAt) { c.picks[role] = 'early'; judge(room, other, `${who} drew too early!`); }
      else { c.picks[role] = Date.now() - c.goAt; judge(room, role, `${who} drew first — ${c.picks[role]} ms`); }
      break;
    }
    case 'meter': {
      const v = Number(value);
      assert(Date.now() >= c.goAt - 150, 'Wait for GO!');
      assert(c.picks[role] === undefined, 'Already stopped.');
      assert(v >= 0 && v <= 1, 'Bad value.');
      c.picks[role] = v;
      if (c.picks.payer !== undefined && c.picks.owner !== undefined) {
        const acc = (x) => Math.round(100 - Math.abs(x - 0.5) * 200);
        const A = acc(c.picks.payer), B = acc(c.picks.owner);
        judge(room, A === B ? 'tie' : A > B ? 'payer' : 'owner', `${A}% vs ${B}% accuracy`);
      }
      break;
    }
    case 'timer': {
      const v = Number(value);
      assert(Date.now() >= c.goAt - 150, 'Wait for GO!');
      assert(c.picks[role] === undefined, 'Already stopped.');
      assert(v > 0 && v < 30, 'Bad value.');
      c.picks[role] = Math.round(v * 100) / 100;
      if (c.picks.payer !== undefined && c.picks.owner !== undefined) {
        const A = Math.abs(c.picks.payer - 5), B = Math.abs(c.picks.owner - 5);
        judge(room, A === B ? 'tie' : A < B ? 'payer' : 'owner', `${c.picks.payer.toFixed(2)}s vs ${c.picks.owner.toFixed(2)}s`);
      }
      break;
    }
    case 'memory': {
      const now = Date.now();
      assert(now >= c.goAt, 'Wait for GO!');
      assert(!(c.lock[role] > now), 'Locked out for a moment!');
      if (String(value) === c.seq) { c.picks[role] = true; judge(room, role, `${who} remembered it first`); }
      else { c.lock[role] = now + msc(2000); throw new Error('Wrong order! Locked out for 2 seconds.'); }
      break;
    }
    case 'math': {
      const now = Date.now();
      assert(!(c.lock[role] > now), 'Locked out for a moment!');
      if (Number(value) === c.answer) { c.picks[role] = c.answer; judge(room, role, `${who} got ${c.answer} first`); }
      else { c.lock[role] = now + msc(1500); throw new Error('Wrong! Locked out for 1.5 seconds.'); }
      break;
    }
  }
}

// ---------- bankruptcy ----------
function bankrupt(room, p) {
  const creditor = p.creditor ? player(room, p.creditor) : null;
  // sell buildings back to bank at half price
  Object.entries(room.props).forEach(([i, pr]) => {
    if (pr.owner === p.id && pr.houses) { p.cash += pr.houses * B.SPACES[i].house / 2; pr.houses = 0; }
  });
  if (creditor && !creditor.bankrupt) {
    creditor.cash += p.cash; // negative balance claws back the unpaid part
    Object.values(room.props).forEach((pr) => { if (pr.owner === p.id) pr.owner = creditor.id; });
    creditor.jailCards.push(...p.jailCards);
    log(room, `${p.name} is bankrupt! Their assets go to ${creditor.name}.`);
  } else {
    Object.keys(room.props).forEach((i) => { if (room.props[i].owner === p.id) delete room.props[i]; });
    log(room, `${p.name} is bankrupt! Their properties return to the bank.`);
  }
  p.cash = 0; p.jailCards = []; p.bankrupt = true; p.inJail = false;
  room.trades = room.trades.filter((t) => t.from !== p.id && t.to !== p.id);
  if (room.pendingRent && (room.pendingRent.payer === p.id || room.pendingRent.owner === p.id)) {
    clearTimeout(room.chTimer); room.challenge = null; room.pendingRent = null;
    if (current(room).id !== p.id) { room.phase = 'paid'; afterMove(room); }
  }
  if (room.auction) {
    const a = room.auction;
    if (a.bidder === p.id) { a.bidder = null; a.bid = 0; }
    if (!a.passed.includes(p.id)) a.passed.push(p.id);
    if (a.turn === p.id) auctionAdvance(room); else checkAuction(room);
  }
  const left = active(room);
  if (left.length === 1) {
    room.phase = 'over'; room.winner = left[0].id;
    log(room, `🏆 ${left[0].name} wins the game!`);
    return;
  }
  if (current(room).id === p.id) nextTurn(room);
}

function nextTurn(room) {
  if (room.phase === 'over') return;
  clearTimeout(room.auctionTimer); room.auction = null;
  clearTimeout(room.chTimer); room.challenge = null; room.pendingRent = null;
  let n = room.turn;
  do { n = (n + 1) % room.players.length; } while (room.players[n].bankrupt);
  room.turn = n; room.phase = 'roll'; room.doubles = 0; room.rollAgain = false;
  log(room, `— ${current(room).name}'s turn —`);
}

// ---------- actions ----------
function assert(c, msg) { if (!c) throw new Error(msg); }

function handle(room, pid, a) {
  const p = player(room, pid);
  assert(p, 'Not in this game.');
  if (a.type === 'start') {
    assert(room.phase === 'lobby', 'Already started.');
    assert(room.host === pid, 'Only the host can start.');
    assert(room.players.length >= 2, 'Need at least 2 players.');
    room.players = shuffle(room.players);
    room.turn = 0; room.phase = 'roll';
    log(room, `Game started! Turn order: ${room.players.map((q) => q.name).join(', ')}.`);
    log(room, `— ${current(room).name}'s turn —`);
    return;
  }
  if (a.type === 'settings') {
    assert(room.phase === 'lobby', 'Settings are locked once the game starts.');
    assert(room.host === pid, 'Only the host can change settings.');
    if ('challenges' in a) room.settings.challenges = !!a.challenges;
    return;
  }
  if (a.type === 'pickChar') {
    assert(room.phase === 'lobby', 'Characters are locked once the game starts.');
    if (a.img) {
      assert(typeof a.img === 'string' && a.img.length < 60000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(a.img), 'That image could not be used.');
      p.img = a.img; p.char = null;
    } else {
      const c = B.CHARACTERS.find((x) => x.id === a.char);
      assert(c, 'Unknown character.');
      assert(!room.players.some((q) => q.id !== pid && q.char === c.id), 'Someone already picked that character.');
      p.char = c.id; p.img = null;
    }
    return;
  }
  assert(room.phase !== 'lobby', 'Game has not started.');
  assert(room.phase !== 'over', 'Game is over.');
  assert(!p.bankrupt || a.type === 'kick', 'You are bankrupt.');
  const mine = current(room).id === pid;
  const prop = (i) => { assert(Number.isInteger(i) && isOwnable(i), 'Bad space.'); return room.props[i]; };

  switch (a.type) {
    case 'roll': {
      assert(mine && room.phase === 'roll', 'You cannot roll now.');
      assert(p.cash >= 0, 'Raise funds before rolling.');
      const d = room.forceDice || [1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)];
      room.forceDice = null;
      room.dice = d; room.rollId = (room.rollId || 0) + 1;
      const dbl = d[0] === d[1];
      log(room, `${p.name} rolls ${d[0]} + ${d[1]}${dbl ? ' (doubles!)' : ''}.`);
      room.phase = 'moving';
      if (p.inJail) {
        if (dbl) { p.inJail = false; log(room, `${p.name} rolls out of Jail.`); room.rollAgain = false; moveBy(room, p, d[0] + d[1]); }
        else if (++p.jailTurns >= 3) {
          pay(room, p.id, null, B.JAIL_FINE); p.inJail = false;
          log(room, `${p.name} pays $${B.JAIL_FINE} after 3 turns and leaves Jail.`);
          room.rollAgain = false; moveBy(room, p, d[0] + d[1]);
        } else { log(room, `${p.name} stays in Jail.`); room.rollAgain = false; }
      } else {
        room.doubles = dbl ? room.doubles + 1 : 0;
        if (room.doubles === 3) { log(room, `${p.name} rolled doubles three times!`); sendToJail(room, p); }
        else { room.rollAgain = dbl; moveBy(room, p, d[0] + d[1]); }
      }
      afterMove(room);
      break;
    }
    case 'payJail':
      assert(mine && room.phase === 'roll' && p.inJail, 'Not now.');
      assert(p.cash >= B.JAIL_FINE, 'Not enough cash.');
      pay(room, p.id, null, B.JAIL_FINE); p.inJail = false;
      log(room, `${p.name} pays $${B.JAIL_FINE} to leave Jail.`);
      break;
    case 'jailCard':
      assert(mine && room.phase === 'roll' && p.inJail && p.jailCards.length, 'Not now.');
      p.jailCards.shift(); p.inJail = false;
      log(room, `${p.name} uses a Get Out of Jail Free card.`);
      break;
    case 'buy': {
      assert(mine && room.phase === 'buy', 'Nothing to buy.');
      const s = B.SPACES[p.pos];
      assert(p.cash >= s.price, 'Not enough cash.');
      pay(room, p.id, null, s.price);
      room.props[p.pos] = { owner: p.id, houses: 0, mortgaged: false };
      log(room, `${p.name} buys ${s.name} for $${s.price}.`);
      io.to(room.code).emit('sfx', 'buy');
      room.phase = 'bought'; afterMove(room);
      break;
    }
    case 'decline':
      assert(mine && room.phase === 'buy', 'Nothing to decline.');
      startAuction(room, p.pos);
      break;
    case 'bid': {
      const au = room.auction;
      assert(room.phase === 'auction' && au, 'No auction.');
      assert(au.turn === pid, `It's ${name(room, au.turn)}'s turn to bid.`);
      const amt = Math.floor(Number(a.amount));
      assert(amt > au.bid, `Bid must be more than $${au.bid}.`);
      assert(amt <= p.cash, 'You cannot afford that bid.');
      au.bid = amt; au.bidder = pid;
      log(room, `${p.name} bids $${amt}.`);
      auctionAdvance(room);
      break;
    }
    case 'pass': {
      const au = room.auction;
      assert(room.phase === 'auction' && au, 'No auction.');
      assert(au.turn === pid, `It's ${name(room, au.turn)}'s turn to bid.`);
      au.passed.push(pid); log(room, `${p.name} passes.`);
      auctionAdvance(room);
      break;
    }
    case 'payRent': {
      const r = room.pendingRent;
      assert(room.phase === 'rent' && r && r.payer === pid, 'No rent to pay.');
      pay(room, pid, r.owner, r.amount);
      log(room, `${p.name} pays $${r.amount} rent to ${name(room, r.owner)}.`);
      room.pendingRent = null; room.phase = 'paid'; afterMove(room);
      break;
    }
    case 'challenge': {
      const r = room.pendingRent;
      assert(room.phase === 'rent' && r && r.payer === pid, 'Nothing to challenge.');
      startChallenge(room);
      break;
    }
    case 'chMove':
      chMove(room, pid, a.value);
      break;
    case 'endTurn':
      assert(mine && room.phase === 'done', 'You cannot end your turn yet.');
      assert(p.cash >= 0, 'You are in debt — sell, mortgage, trade, or declare bankruptcy.');
      nextTurn(room);
      break;
    case 'build': {
      const pr = prop(a.idx), s = B.SPACES[a.idx];
      assert(pr && pr.owner === pid && s.type === 'property', 'Not yours.');
      assert(ownsGroup(room, pid, s.group), 'You need the full color set.');
      const g = groupIdx(s.group);
      assert(g.every((i) => !room.props[i].mortgaged), 'Unmortgage the set first.');
      assert(pr.houses < 5, 'Already has a hotel.');
      assert(pr.houses <= Math.min(...g.map((i) => room.props[i].houses)), 'Build evenly across the set.');
      assert(p.cash >= s.house, 'Not enough cash.');
      pay(room, pid, null, s.house); pr.houses++;
      log(room, `${p.name} builds ${pr.houses === 5 ? 'a hotel' : 'a house'} on ${s.name}.`);
      break;
    }
    case 'sell': {
      const pr = prop(a.idx), s = B.SPACES[a.idx];
      assert(pr && pr.owner === pid && pr.houses > 0, 'Nothing to sell.');
      const g = groupIdx(s.group);
      assert(pr.houses >= Math.max(...g.map((i) => room.props[i].houses)), 'Sell evenly across the set.');
      pr.houses--; p.cash += s.house / 2;
      if (p.cash >= 0) p.creditor = undefined;
      log(room, `${p.name} sells a building on ${s.name} for $${s.house / 2}.`);
      break;
    }
    case 'mortgage': {
      const pr = prop(a.idx), s = B.SPACES[a.idx];
      assert(pr && pr.owner === pid && !pr.mortgaged, 'Cannot mortgage.');
      if (s.group) assert(groupIdx(s.group).every((i) => !room.props[i] || !room.props[i].houses), 'Sell buildings in this set first.');
      pr.mortgaged = true; p.cash += s.price / 2;
      log(room, `${p.name} mortgages ${s.name} for $${s.price / 2}.`);
      break;
    }
    case 'unmortgage': {
      const pr = prop(a.idx), s = B.SPACES[a.idx];
      assert(pr && pr.owner === pid && pr.mortgaged, 'Not mortgaged.');
      const cost = Math.ceil(s.price / 2 * 1.1);
      assert(p.cash >= cost, 'Not enough cash.');
      pay(room, pid, null, cost); pr.mortgaged = false;
      log(room, `${p.name} lifts the mortgage on ${s.name} for $${cost}.`);
      break;
    }
    case 'bankrupt':
      if (p.cash >= 0) { p.creditor = null; log(room, `${p.name} declares bankruptcy and leaves the game.`); }
      bankrupt(room, p);
      break;
    case 'proposeTrade': {
      const to = player(room, a.to);
      assert(to && !to.bankrupt && to.id !== pid, 'Pick another player.');
      const clean = (o) => ({ cash: Math.max(0, Math.floor(Number(o.cash) || 0)), props: [...new Set((o.props || []).map(Number))], jailCards: Math.max(0, Math.floor(Number(o.jailCards) || 0)) });
      const t = { id: crypto.randomBytes(4).toString('hex'), from: pid, to: to.id, give: clean(a.give || {}), get: clean(a.get || {}) };
      validateTrade(room, t);
      room.trades = room.trades.filter((x) => !(x.from === pid && x.to === to.id));
      room.trades.push(t);
      log(room, `${p.name} proposes a trade to ${to.name}.`);
      io.to(room.code).emit('sfx', 'trade');
      break;
    }
    case 'acceptTrade': case 'rejectTrade': case 'cancelTrade': {
      const t = room.trades.find((x) => x.id === a.id);
      assert(t, 'Trade no longer exists.');
      if (a.type === 'cancelTrade') assert(t.from === pid, 'Not your trade.');
      else assert(t.to === pid, 'Not your trade.');
      room.trades = room.trades.filter((x) => x !== t);
      if (a.type === 'acceptTrade') {
        try { validateTrade(room, t); } catch (e) { log(room, `Trade between ${name(room, t.from)} and ${name(room, t.to)} cancelled: ${e.message}`); break; }
        executeTrade(room, t);
      }
      else log(room, `${p.name} ${a.type === 'rejectTrade' ? 'rejects' : 'cancels'} a trade.`);
      break;
    }
    case 'kick': {
      assert(room.host === pid, 'Only the host can remove players.');
      const k = player(room, a.id);
      assert(k && !k.bankrupt && k.id !== pid, 'Cannot remove that player.');
      k.creditor = null;
      log(room, `Host removed ${k.name}.`);
      bankrupt(room, k);
      break;
    }
    default: throw new Error('Unknown action.');
  }
}

function validateTrade(room, t) {
  const from = player(room, t.from), to = player(room, t.to);
  assert(t.give.cash + t.give.props.length + t.give.jailCards + t.get.cash + t.get.props.length + t.get.jailCards > 0, 'Trade is empty.');
  const check = (pl, side) => {
    assert(side.cash <= Math.max(0, pl.cash), `${pl.name} doesn't have $${side.cash}.`);
    assert(side.jailCards <= pl.jailCards.length, `${pl.name} doesn't have that many jail cards.`);
    side.props.forEach((i) => {
      assert(isOwnable(i) && room.props[i] && room.props[i].owner === pl.id, `${pl.name} doesn't own ${B.SPACES[i] ? B.SPACES[i].name : 'that'}.`);
      const g = B.SPACES[i].group;
      if (g) assert(groupIdx(g).every((j) => !room.props[j] || !room.props[j].houses), `Sell buildings on the ${g} set before trading it.`);
    });
  };
  check(from, t.give); check(to, t.get);
}

function executeTrade(room, t) {
  const from = player(room, t.from), to = player(room, t.to);
  pay(room, from.id, to.id, t.give.cash); pay(room, to.id, from.id, t.get.cash);
  t.give.props.forEach((i) => (room.props[i].owner = to.id));
  t.get.props.forEach((i) => (room.props[i].owner = from.id));
  to.jailCards.push(...from.jailCards.splice(0, t.give.jailCards));
  from.jailCards.push(...to.jailCards.splice(0, t.get.jailCards));
  [from, to].forEach((q) => { if (q.cash >= 0) q.creditor = undefined; });
  log(room, `${to.name} accepts ${from.name}'s trade.`);
}

// ---------- sockets ----------
function publicState(room) {
  const { auctionTimer, chTimer, decks, forceDice, ...rest } = room;
  if (rest.challenge) {
    const { answer, secret, ...c } = rest.challenge;
    if (['meter', 'timer'].includes(c.type) && !c.result) c.picks = Object.fromEntries(Object.keys(c.picks).map((k) => [k, true]));
    if (c.type === 'rps' && !c.result) c.picks = Object.fromEntries(Object.keys(c.picks).map((k) => [k, true]));
    rest.challenge = c;
  }
  rest.now = Date.now();
  return rest;
}
function broadcast(room) { room.version = (room.version || 0) + 1; io.to(room.code).emit('state', publicState(room)); }

io.on('connection', (socket) => {
  let room = null, pid = null;

  function attach(r, id) {
    room = r; pid = id; socket.data.pid = id;
    socket.join(r.code);
    const p = player(r, id); p.connected = true;
    socket.emit('joined', { code: r.code, playerId: id });
    broadcast(r);
  }

  socket.on('create', ({ name: n } = {}) => {
    n = String(n || '').trim().slice(0, 16);
    if (!n) return socket.emit('errorMsg', 'Enter a name.');
    const code = newCode(), id = crypto.randomUUID();
    const r = {
      code, host: id, phase: 'lobby', turn: 0, dice: [1, 1], doubles: 0, rollAgain: false,
      players: [], props: {}, trades: [], log: [], chat: [], auction: null, lastCard: null, winner: null,
      settings: { challenges: true }, pendingRent: null, challenge: null,
      decks: { fortune: shuffle(B.FORTUNE.map((_, i) => i)), community: shuffle(B.COMMUNITY.map((_, i) => i)) },
      lastActive: Date.now()
    };
    r.players.push(newPlayer(id, n, 0));
    assignChar(r, r.players[0]);
    rooms.set(code, r);
    log(r, `${n} created the game.`);
    attach(r, id);
  });

  socket.on('join', ({ code, name: n, playerId } = {}) => {
    const r = rooms.get(String(code || '').toUpperCase().trim());
    if (!r) return socket.emit('errorMsg', 'Game not found.');
    if (playerId && player(r, playerId)) return attach(r, playerId); // reconnect
    n = String(n || '').trim().slice(0, 16);
    if (!n) return socket.emit('errorMsg', 'Enter a name.');
    if (r.phase !== 'lobby') return socket.emit('errorMsg', 'That game already started.');
    if (r.players.length >= 6) return socket.emit('errorMsg', 'Game is full (6 players).');
    if (r.players.some((p) => p.name.toLowerCase() === n.toLowerCase())) return socket.emit('errorMsg', 'Name taken in this game.');
    const id = crypto.randomUUID();
    const used = r.players.map((p) => p.color);
    r.players.push(newPlayer(id, n, COLORS.findIndex((c) => !used.includes(c))));
    assignChar(r, r.players[r.players.length - 1]);
    log(r, `${n} joined.`);
    attach(r, id);
  });

  socket.on('action', (a = {}) => {
    if (!room) return;
    try { handle(room, pid, a); room.lastActive = Date.now(); broadcast(room); }
    catch (e) { socket.emit('errorMsg', e.message); socket.emit('state', publicState(room)); }
  });

  // Test-only hooks. Never active unless the server is started with DEBUG_HOOKS=1.
  if (process.env.DEBUG_HOOKS === '1') socket.on('debug', (cmd = {}) => {
    if (!room) return;
    if (cmd.own) room.props[cmd.own.idx] = { owner: cmd.own.pid, houses: cmd.own.houses || 0, mortgaged: false };
    if (cmd.dice) room.forceDice = cmd.dice;
    if (cmd.cash) player(room, cmd.cash.pid).cash = cmd.cash.amount;
    if (cmd.pos) player(room, cmd.pos.pid).pos = cmd.pos.pos;
    broadcast(room);
  });

  socket.on('chTap', (n) => {
    if (room && chTap(room, pid, n)) io.to(room.code).emit('chLive', { id: room.challenge.id, round: room.challenge.round, live: room.challenge.live });
  });

  socket.on('chat', (text) => {
    if (!room) return;
    text = String(text || '').trim().slice(0, 300);
    if (!text) return;
    room.chat.push({ name: player(room, pid).name, color: player(room, pid).color, text, t: Date.now() });
    if (room.chat.length > 100) room.chat.shift();
    broadcast(room);
  });

  socket.on('disconnect', () => {
    if (!room) return;
    const p = player(room, pid);
    if (p && ![...io.sockets.adapter.rooms.get(room.code) || []].some((sid) => io.sockets.sockets.get(sid)?.data?.pid === pid)) p.connected = false;
    broadcast(room);
  });

});

function assignChar(room, p) {
  const free = B.CHARACTERS.filter((c) => !room.players.some((q) => q.char === c.id));
  p.char = free[Math.floor(Math.random() * free.length)].id;
}

function newPlayer(id, n, colorIdx) {
  return { id, name: n, color: COLORS[colorIdx], char: null, img: null, cash: B.START_CASH, pos: 0, inJail: false, jailTurns: 0, jailCards: [], bankrupt: false, connected: true };
}

// drop games idle for 6 hours
setInterval(() => {
  const cutoff = Date.now() - 6 * 3600e3;
  for (const [c, r] of rooms) if (r.lastActive < cutoff && !r.players.some((p) => p.connected)) { clearTimeout(r.auctionTimer); clearTimeout(r.chTimer); rooms.delete(c); }
}, 10 * 60e3).unref();

const PORT = process.env.PORT || 3000;
if (require.main === module) server.listen(PORT, () => console.log(`Monopoly server on http://localhost:${PORT}`));
module.exports = { server, rooms, handle };
