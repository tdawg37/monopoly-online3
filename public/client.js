/* global io, BOARD */
const { SPACES, GROUPS, CHARACTERS } = BOARD;
const socket = io();
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let S = null, me = null, code = null, lastLogLen = 0, lastChatLen = 0, tab = 'log', lastCardT = 0, lastTurn = null;
const shown = {};      // playerId -> { pos, jailed } : where the piece is drawn right now
let lastCash = {};     // playerId -> cash at last render (for floating +/- labels)
const queue = []; let animating = false;
let diceShown = null;   // the faces on screen; only the roll animation or a fresh render changes them

// ---------- connection ----------
const params = new URLSearchParams(location.search);
if (params.get('room')) $('#codeInput').value = params.get('room').toUpperCase();
$('#nameInput').value = localStorage.getItem('mono:name') || '';

function tryRejoin() {
  const c = params.get('room') || code;
  const id = c && localStorage.getItem('mono:' + c.toUpperCase());
  if (c && id) socket.emit('join', { code: c, playerId: id });
}
socket.on('connect', tryRejoin);

$('#createBtn').onclick = () => { saveName(); socket.emit('create', { name: $('#nameInput').value }); };
$('#joinBtn').onclick = () => { saveName(); socket.emit('join', { code: $('#codeInput').value, name: $('#nameInput').value }); };
$('#codeInput').onkeydown = (e) => { if (e.key === 'Enter') $('#joinBtn').click(); };
$('#nameInput').onkeydown = (e) => { if (e.key === 'Enter') ($('#codeInput').value ? $('#joinBtn') : $('#createBtn')).click(); };
function saveName() { localStorage.setItem('mono:name', $('#nameInput').value.trim()); }

socket.on('joined', ({ code: c, playerId }) => {
  code = c; me = playerId;
  localStorage.setItem('mono:' + c, playerId);
  history.replaceState(null, '', '?room=' + c);
});
socket.on('errorMsg', toast);
socket.on('state', (st) => { st.recvAt = Date.now(); queue.push(st); if (!animating) pump(); });

const act = (type, extra = {}) => socket.emit('action', { type, ...extra });

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => (t.hidden = true), 3000);
}

// ---------- state queue: animate the change, then render it ----------
async function pump() {
  animating = true;
  while (queue.length) {
    const st = queue.shift(), prev = S;
    const canAnimate = prev && prev.phase !== 'lobby' && st.phase !== 'lobby' && prev.version !== st.version && queue.length < 3 && !document.hidden;
    if (canAnimate) {
      $('#actions').classList.add('busy');
      try { await animate(prev, st); } catch (e) { console.error(e); }
    }
    S = st;
    render();
  }
  $('#actions').classList.remove('busy');
  animating = false;
}

async function animate(prev, st) {
  if (st.rollId !== prev.rollId) await rollDice(st.dice);
  for (const p of st.players) {
    const o = prev.players.find((q) => q.id === p.id);
    if (!o || p.bankrupt || o.bankrupt) continue;
    if (o.pos === p.pos && o.inJail === p.inJail) continue;
    if (p.inJail && !o.inJail) { await flyTo(p.id, 10, true); continue; }
    let steps = (p.pos - o.pos + 40) % 40, dir = 1;
    if (steps >= 30) { dir = -1; steps = 40 - steps; }        // "go back 3 spaces"
    if (steps === 0) { shown[p.id] = { pos: p.pos, jailed: p.inJail }; layoutPieces(); continue; }
    const ms = Math.max(60, Math.min(170, 1700 / steps));
    setPieceSpeed(p.id, ms);
    for (let k = 1; k <= steps; k++) {
      shown[p.id] = { pos: (o.pos + dir * k + 40) % 40, jailed: false };
      layoutPieces(); hop(p.id, ms);
      await sleep(ms);
    }
    setPieceSpeed(p.id, 200);
    flashTile(p.pos);
    await sleep(120);
  }
}

async function rollDice(final) {
  const d = $('#dice'); d.classList.add('rolling');
  const t0 = Date.now();
  while (Date.now() - t0 < 700) {
    d.children[0].innerHTML = dieHTML(1 + Math.floor(Math.random() * 6));
    d.children[1].innerHTML = dieHTML(1 + Math.floor(Math.random() * 6));
    await sleep(70);
  }
  diceShown = final.slice();
  d.children[0].innerHTML = dieHTML(final[0]); d.children[1].innerHTML = dieHTML(final[1]);
  d.classList.remove('rolling'); d.classList.add('settle');
  setTimeout(() => d.classList.remove('settle'), 350);
  if (final[0] === final[1]) { d.classList.add('doubles'); setTimeout(() => d.classList.remove('doubles'), 1200); }
  await sleep(250);
}

async function flyTo(pid, pos, jailed) {
  const el = pieceEl(pid); if (!el) return;
  el.classList.add('flying'); setPieceSpeed(pid, 700);
  shown[pid] = { pos, jailed }; layoutPieces();
  await sleep(720);
  el.classList.remove('flying'); setPieceSpeed(pid, 200);
  flashTile(pos);
}

// ---------- board geometry ----------
function cell(i) {
  if (i <= 10) return { r: 11, c: 11 - i, side: 'bottom' };
  if (i <= 20) return { r: 11 - (i - 10), c: 1, side: 'left' };
  if (i <= 30) return { r: 1, c: 1 + (i - 20), side: 'top' };
  return { r: 1 + (i - 30), c: 11, side: 'right' };
}
const ICONS = { go: '➡️', parking: '🅿️', gotojail: '👮', fortune: '❓', community: '📦', rail: '🚂' };
const tileEl = (i) => document.querySelector(`.tile[data-idx="${i}"]`);

function buildBoard() {
  const board = $('#board');
  SPACES.forEach((s, i) => {
    const { r, c, side } = cell(i);
    const el = document.createElement('div');
    const corner = [0, 10, 20, 30].includes(i);
    el.className = `tile ${side}${corner ? ' corner' : ''}${i === 10 ? ' jail-cell' : ''}`;
    el.style.gridRow = r; el.style.gridColumn = c;
    el.dataset.idx = i;
    let icon = ICONS[s.type] || '';
    if (s.type === 'utility') icon = i === 12 ? '💡' : '🚰';
    if (s.type === 'tax') icon = i === 4 ? '💰' : '💍';
    el.innerHTML =
      (s.group ? `<div class="bar" style="--c:${GROUPS[s.group]}"></div>` : '') +
      `<div class="nm">${i === 0 ? 'COLLECT $200<br>' : ''}${i === 10 ? 'JUST VISITING' : esc(s.name)}</div>` +
      (icon ? `<div class="icon">${icon}</div>` : '') +
      (s.price ? `<div class="pr">$${s.price}</div>` : s.amount ? `<div class="pr">Pay $${s.amount}</div>` : '<div></div>') +
      '<div class="houses"></div><div class="owner-flag" hidden></div>';
    el.onclick = () => showDeed(i);
    board.appendChild(el);
  });
}
buildBoard();

function tileCenter(i, jailed) {
  const el = tileEl(i);
  const x = el.offsetLeft, y = el.offsetTop, w = el.offsetWidth, h = el.offsetHeight;
  if (i === 10) return jailed ? [x + w * 0.69, y + h * 0.31] : [x + w * 0.62, y + h * 0.82];
  const { side } = cell(i);
  // nudge away from the color bar so pieces sit on the open part of the tile
  const bar = SPACES[i].group ? 0.11 : 0;
  if (side === 'bottom') return [x + w / 2, y + h * (0.5 + bar)];
  if (side === 'top') return [x + w / 2, y + h * (0.5 - bar)];
  if (side === 'left') return [x + w * (0.5 - bar), y + h / 2];
  if (side === 'right') return [x + w * (0.5 + bar), y + h / 2];
  return [x + w / 2, y + h / 2];
}

// ---------- pieces ----------
const P = (id) => S.players.find((p) => p.id === id);
const myP = () => P(me);
const cur = () => S.players[S.turn];
const charOf = (p) => CHARACTERS.find((c) => c.id === p.char);
const pieceEl = (pid) => document.querySelector(`.piece[data-id="${pid}"]`);

function avatar(p, cls = 'av') {
  const c = charOf(p);
  if (p.img) return `<span class="${cls}" style="--pc:${p.color};background-image:url(${p.img})"></span>`;
  if (c && c.art) return `<span class="${cls}" style="--pc:${p.color};background-image:url(${c.art})"></span>`;
  return `<span class="${cls}" style="--pc:${p.color}">${c ? c.emoji : esc(p.name[0].toUpperCase())}</span>`;
}

function syncPieces() {
  const layer = $('#pieces');
  const alive = S.players.filter((p) => !p.bankrupt);
  layer.querySelectorAll('.piece').forEach((el) => { if (!alive.some((p) => p.id === el.dataset.id)) el.remove(); });
  alive.forEach((p) => {
    let el = pieceEl(p.id);
    const look = (p.img || p.char || '') + p.color;
    if (!el) {
      el = document.createElement('div'); el.className = 'piece'; el.dataset.id = p.id;
      layer.appendChild(el);
    }
    if (el.dataset.look !== look) { el.innerHTML = avatar(p, 'pc'); el.dataset.look = look; }
    el.title = `${p.name}${charOf(p) ? ' — ' + charOf(p).name : ''}`;
    el.classList.toggle('turn', cur().id === p.id && S.phase !== 'over');
    if (!shown[p.id]) shown[p.id] = { pos: p.pos, jailed: p.inJail };
  });
}

function layoutPieces() {
  const groups = {};
  S.players.filter((p) => !p.bankrupt && shown[p.id]).forEach((p) => {
    const k = shown[p.id].pos + (shown[p.id].pos === 10 && shown[p.id].jailed ? 'J' : '');
    (groups[k] = groups[k] || []).push(p.id);
  });
  const tok = pieceSize();
  Object.values(groups).forEach((ids) => ids.forEach((id, k) => {
    const sh = shown[id]; const [cx, cy] = tileCenter(sh.pos, sh.jailed);
    let ox = 0, oy = 0;
    if (ids.length > 1) { const a = (k / ids.length) * Math.PI * 2 - Math.PI / 2, r = tok * (ids.length > 3 ? 0.5 : 0.38); ox = Math.cos(a) * r; oy = Math.sin(a) * r; }
    const el = pieceEl(id);
    if (el) { el.style.transform = `translate(${cx + ox}px, ${cy + oy}px)`; el.style.zIndex = Math.round(cy + oy); }
  }));
}
const pieceSize = () => $('#board').offsetWidth / 28;

function setPieceSpeed(pid, ms) { const el = pieceEl(pid); if (el) el.style.transitionDuration = ms + 'ms'; }
function hop(pid, ms) {
  const el = pieceEl(pid); if (!el) return;
  const inner = el.firstElementChild;
  inner.style.animationDuration = ms + 'ms';
  inner.classList.remove('hop'); void inner.offsetWidth; inner.classList.add('hop');
}
function flashTile(i) {
  const el = tileEl(i); el.classList.remove('landed'); void el.offsetWidth; el.classList.add('landed');
}
function floatText(pid, text, good) {
  const sh = shown[pid]; if (!sh) return;
  const [x, y] = tileCenter(sh.pos, sh.jailed);
  const f = document.createElement('div');
  f.className = 'floater ' + (good ? 'good' : 'bad'); f.textContent = text;
  f.style.left = x + 'px'; f.style.top = (y - pieceSize() * 0.7) + 'px';
  $('#pieces').appendChild(f);
  setTimeout(() => f.remove(), 1600);
}

window.addEventListener('resize', () => { if (S && S.phase !== 'lobby') layoutPieces(); });

// ---------- sound ----------
// house: a house/hotel is built · buy: a property is bought after landing · trade: a trade is proposed
const SOUNDS = {};
['house', 'buy', 'trade'].forEach((k) => { SOUNDS[k] = new Audio(`sounds/${k}.mp3`); SOUNDS[k].preload = 'auto'; });
let muted = localStorage.getItem('mono:muted') === '1';
function playSfx(name) {
  const a = SOUNDS[name];
  if (muted || !a) return;
  try { a.currentTime = 0; const p = a.play(); if (p) p.catch(() => {}); } catch (e) { /* autoplay blocked */ }
}
socket.on('sfx', playSfx);
function drawMute() { $('#muteBtn').textContent = muted ? '🔇' : '🔊'; $('#muteBtn').title = muted ? 'Sound off' : 'Sound on'; }
$('#muteBtn').onclick = () => { muted = !muted; localStorage.setItem('mono:muted', muted ? '1' : '0'); drawMute(); };
drawMute();

// ---------- board size ----------
const zoomInput = $('#zoom');
function applyZoom(z) { document.documentElement.style.setProperty('--zoom', z); localStorage.setItem('mono:zoom', z); if (S && S.phase !== 'lobby') requestAnimationFrame(layoutPieces); }
zoomInput.value = localStorage.getItem('mono:zoom') || '1';
applyZoom(zoomInput.value);
zoomInput.oninput = () => applyZoom(zoomInput.value);

// ---------- rendering ----------
function render() {
  if (!S) return;
  const lobby = S.phase === 'lobby';
  $('#lobby').hidden = !lobby; $('#game').hidden = lobby;
  if (lobby) return renderLobby();
  renderBoard();
  syncPieces();
  S.players.forEach((p) => { if (!p.bankrupt) shown[p.id] = { pos: p.pos, jailed: p.inJail }; });
  layoutPieces();
  diceShown = S.dice.slice();
  renderCenter(); renderPlayers(); renderMyProps(); renderTrades(); renderFeeds();
  // floating money changes
  S.players.forEach((p) => {
    const before = lastCash[p.id];
    if (before !== undefined && before !== p.cash && !p.bankrupt) floatText(p.id, (p.cash > before ? '+' : '−') + '$' + Math.abs(p.cash - before).toLocaleString(), p.cash > before);
    lastCash[p.id] = p.cash;
  });
  if (S.phase === 'over') showWinner();
}

function renderLobby() {
  $('#lobby-entry').hidden = true; $('#lobby-wait').hidden = false;
  $('#roomCode').textContent = S.code;
  $('#lobbyPlayers').innerHTML = S.players.map((p) => {
    const c = charOf(p);
    return `<li>${avatar(p)}<span><b>${esc(p.name)}</b> <span class="muted">${c ? esc(c.name) : p.img ? 'Custom picture' : ''}</span></span>${p.id === S.host ? ' <span class="badge">host</span>' : ''}${p.id === me ? ' <span class="badge">you</span>' : ''}</li>`;
  }).join('');
  const groups = [...new Set(CHARACTERS.map((c) => c.group))];
  $('#charGrid').innerHTML = groups.map((g) => `<div class="cg"><h4>${esc(g)}</h4><div class="chars">${CHARACTERS.filter((c) => c.group === g).map((c) => {
    const taker = S.players.find((p) => p.char === c.id);
    const mine = taker && taker.id === me;
    return `<button class="char${mine ? ' mine' : ''}${taker && !mine ? ' taken' : ''}" data-char="${c.id}" ${taker && !mine ? `disabled title="Taken by ${esc(taker.name)}"` : ''} ${taker ? `style="--pc:${taker.color}"` : ''}>
      <span class="ce">${c.art ? `<img src="${c.art}" alt="">` : c.emoji}</span><span class="cn">${esc(c.name)}</span>${taker && !mine ? `<span class="ct">${esc(taker.name)}</span>` : ''}</button>`;
  }).join('')}</div></div>`).join('');
  document.querySelectorAll('[data-char]').forEach((b) => (b.onclick = () => act('pickChar', { char: b.dataset.char })));
  const host = S.host === me;
  const chOn = S.settings && S.settings.challenges;
  $('#settingsBox').innerHTML = host
    ? `<label class="toggle"><input type="checkbox" id="chToggle" ${chOn ? 'checked' : ''}> <span>⚔️ <b>Rent challenges</b> — when you land on someone's property, challenge them to a mini-game. Win: pay nothing. Lose: pay double.</span></label>`
    : `<div class="muted">⚔️ Rent challenges are <b>${chOn ? 'ON' : 'OFF'}</b> for this game.</div>`;
  if ($('#chToggle')) $('#chToggle').onchange = (e) => act('settings', { challenges: e.target.checked });
  $('#startBtn').hidden = !host;
  $('#startBtn').disabled = S.players.length < 2;
  $('#waitMsg').textContent = host ? (S.players.length < 2 ? 'Waiting for at least one more player…' : `${S.players.length} players ready.`) : 'Waiting for the host to start…';
}
$('#startBtn').onclick = () => act('start');
$('#copyLink').onclick = () => {
  const url = location.origin + location.pathname + '?room=' + S.code;
  navigator.clipboard.writeText(url).then(() => toast('Invite link copied'), () => toast(url));
};
$('#uploadPic').onchange = (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const s = Math.min(img.width, img.height);
    c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 128, 128);
    act('pickChar', { img: c.toDataURL('image/jpeg', 0.85) });
    URL.revokeObjectURL(img.src);
  };
  img.onerror = () => toast('Could not read that image.');
  img.src = URL.createObjectURL(file);
};

function renderBoard() {
  document.querySelectorAll('.tile').forEach((el) => {
    const i = +el.dataset.idx, pr = S.props[i];
    el.classList.toggle('mortgaged', !!(pr && pr.mortgaged));
    const flag = el.querySelector('.owner-flag');
    const owner = pr ? pr.owner : '';
    if (flag.dataset.owner !== owner) {
      flag.hidden = !pr;
      if (pr) { flag.style.background = P(pr.owner).color; if (flag.dataset.owner !== undefined) { flag.classList.remove('pop'); void flag.offsetWidth; flag.classList.add('pop'); } }
      flag.dataset.owner = owner;
    }
    const h = el.querySelector('.houses'), hk = String(pr ? pr.houses : 0);
    if (h.dataset.k !== hk) {
      const grew = h.dataset.k !== undefined && +hk > +h.dataset.k;
      h.innerHTML = +hk ? (+hk === 5 ? '<div class="hotel"></div>' : '<div class="house"></div>'.repeat(+hk)) : '';
      if (grew) { h.classList.remove('pop'); void h.offsetWidth; h.classList.add('pop'); playSfx('house'); }
      h.dataset.k = hk;
    }
  });
}

const PIPS = { 1: [5], 2: [1, 9], 3: [1, 5, 9], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };
function dieHTML(n) { let h = ''; for (let k = 1; k <= 9; k++) h += PIPS[n].includes(k) ? '<i></i>' : '<b></b>'; return h; }

function renderCenter() {
  const c = cur(), mine = c.id === me, p = myP();
  const ti = $('#turnInfo');
  ti.innerHTML = S.phase === 'over' ? '' : `${avatar(c, 'av sm')} ${mine ? 'Your turn' : esc(c.name) + "'s turn"}`;
  if (lastTurn !== null && lastTurn !== S.turn) { ti.classList.remove('pulse'); void ti.offsetWidth; ti.classList.add('pulse'); }
  lastTurn = S.turn;
  const dice = $('#dice');
  const faces = diceShown || S.dice;
  if (!dice.classList.contains('rolling')) { dice.children[0].innerHTML = dieHTML(faces[0]); dice.children[1].innerHTML = dieHTML(faces[1]); }

  const cb = $('#cardBox');
  if (S.lastCard && Date.now() - S.lastCard.t < 15000) {
    cb.hidden = false;
    cb.className = 'card-box ' + (S.lastCard.deck === 'Chance' ? 'fortune' : 'community');
    cb.innerHTML = `<b>${S.lastCard.deck}</b>${esc(S.lastCard.text)}<div class="muted">— ${esc(S.lastCard.player)}</div>`;
    if (S.lastCard.t !== lastCardT) { lastCardT = S.lastCard.t; cb.classList.add('flip'); setTimeout(() => { if (S) renderCenter(); }, 15100); }
  } else cb.hidden = true;

  const A = $('#actions'); let h = '';
  if (S.phase === 'over') { A.innerHTML = ''; return; }
  if (p.bankrupt) { A.innerHTML = '<div class="note muted">You are out of the game — spectating.</div>'; return; }

  if (S.phase === 'auction' && S.auction) {
    const au = S.auction, s = SPACES[au.prop];
    const myTurn = au.turn === me, passed = au.passed.includes(me);
    const left = () => Math.max(0, Math.ceil((localTime(au.deadline) - Date.now()) / 1000));
    const chip = (id) => {
      const q = P(id); if (!q) return '';
      const out = au.passed.includes(id) || q.bankrupt, isTurn = id === au.turn, top = id === au.bidder;
      return `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:12px;font-size:12px;font-weight:700;${isTurn ? 'background:#fff3bf;box-shadow:0 0 0 2px #f08c00;' : out ? 'opacity:.45;text-decoration:line-through;' : 'background:#f1f3f5;'}">${isTurn ? '▶ ' : ''}${esc(q.name)}${top ? ' 👑' : ''}</span>`;
    };
    h += `<div class="auction"><div>🔨 Auction: <b>${esc(s.name)}</b> <span class="muted">(list ${money(s.price)})</span></div>
      <div class="big">${au.bidder ? money(au.bid) + ' — ' + esc(P(au.bidder).name) : 'No bids yet'}</div>
      <div style="display:flex;flex-wrap:wrap;gap:5px;justify-content:center;margin:4px 0">${au.order.map(chip).join('')}</div>`;
    if (myTurn) {
      h += `<div class="note"><b>Your turn</b> — bid or pass · <span id="auTimer">${left()}</span>s</div>`;
      h += '<div class="row">' + [10, 50, 100].map((d) => `<button class="btn small" data-bid="${au.bid + d}" ${au.bid + d > p.cash ? 'disabled' : ''}>+${d} (${money(au.bid + d)})</button>`).join('') + '</div>';
      h += `<div class="row"><input id="bidAmt" type="number" min="${au.bid + 1}" placeholder="$"><button class="btn small" id="bidGo">Bid</button><button class="btn small danger" id="passBtn">Pass</button></div>`;
    } else {
      h += `<div class="note muted">${passed ? "You're out of this auction. " : ''}Waiting for ${esc(P(au.turn).name)} to bid or pass… <span id="auTimer">${left()}</span>s</div>`;
    }
    h += '</div>';
    A.innerHTML = h;
    A.querySelectorAll('[data-bid]').forEach((b) => (b.onclick = () => act('bid', { amount: +b.dataset.bid })));
    if ($('#bidGo')) { $('#bidGo').onclick = () => act('bid', { amount: +$('#bidAmt').value }); $('#bidAmt').onkeydown = (e) => { if (e.key === 'Enter') $('#bidGo').click(); }; }
    if ($('#passBtn')) $('#passBtn').onclick = () => act('pass');
    clearInterval(renderCenter.timer);
    renderCenter.timer = setInterval(() => { const t = $('#auTimer'); if (!t || !S.auction) return clearInterval(renderCenter.timer); t.textContent = left(); }, 250);
    return;
  }

  if (S.phase === 'challenge' && S.challenge) return renderChallenge(A);
  clearInterval(renderCenter.chTick);

  if (p.cash < 0) h += `<div class="note warn">You owe ${money(-p.cash)}. Sell buildings, mortgage, or trade to raise cash.</div>`;
  if (S.phase === 'rent' && S.pendingRent) {
    const r = S.pendingRent, s = SPACES[r.prop], own = P(r.owner);
    if (r.payer === me) {
      h += `<div class="note">You landed on <b>${esc(s.name)}</b>. You owe <b>${money(r.amount)}</b> to ${esc(own.name)}.</div>`;
      h += `<button class="btn" data-a="payRent">Pay ${money(r.amount)}</button>`;
      h += `<button class="btn primary challenge-btn" data-a="challenge">⚔️ Challenge — double or nothing</button>`;
      h += `<div class="note muted small">Win a random mini-game and pay $0. Lose and pay ${money(r.amount * 2)}.</div>`;
    } else {
      h += `<div class="note">${esc(P(r.payer).name)} owes <b>${money(r.amount)}</b> to ${esc(own.name)} for ${esc(s.name)}…<br><span class="muted">Will they pay or challenge?</span></div>`;
    }
  } else if (mine) {
    if (S.phase === 'roll') {
      if (p.inJail) {
        h += `<div class="note">You're in Jail (attempt ${p.jailTurns + 1} of 3).</div>`;
        h += `<button class="btn primary" data-a="roll" ${p.cash < 0 ? 'disabled' : ''}>Roll for doubles</button>`;
        h += `<button class="btn" data-a="payJail" ${p.cash < 50 ? 'disabled' : ''}>Pay $50</button>`;
        if (p.jailCards.length) h += '<button class="btn" data-a="jailCard">Use Get Out of Jail card</button>';
      } else h += `<button class="btn primary" data-a="roll" ${p.cash < 0 ? 'disabled' : ''}>${S.rollAgain ? 'Doubles! Roll again' : 'Roll dice'}</button>`;
    } else if (S.phase === 'buy') {
      const s = SPACES[p.pos];
      h += `<div class="note">${esc(s.name)} is for sale.</div>`;
      h += `<button class="btn primary" data-a="buy" ${p.cash < s.price ? 'disabled' : ''}>Buy for $${s.price}</button>`;
      h += '<button class="btn" data-a="decline">Auction it</button>';
      h += `<button class="btn small" data-deed="${p.pos}">View deed</button>`;
    } else if (S.phase === 'done') {
      h += `<button class="btn primary" data-a="endTurn" ${p.cash < 0 ? 'disabled' : ''}>End turn</button>`;
    }
  } else h += `<div class="note muted">Waiting for ${esc(cur().name)}…</div>`;
  if (p.cash < 0) h += '<button class="btn danger" data-a="bankrupt">Declare bankruptcy</button>';
  A.innerHTML = h;
  A.querySelectorAll('[data-a]').forEach((b) => (b.onclick = () => {
    if (b.dataset.a === 'bankrupt' && !confirm('Declare bankruptcy? You will be out of the game.')) return;
    act(b.dataset.a);
  }));
  A.querySelectorAll('[data-deed]').forEach((b) => (b.onclick = () => showDeed(+b.dataset.deed)));
}

function netWorth(p) {
  let w = p.cash;
  Object.entries(S.props).forEach(([i, pr]) => { if (pr.owner === p.id) { const s = SPACES[i]; w += (pr.mortgaged ? s.price / 2 : s.price) + (pr.houses || 0) * (s.house || 0); } });
  return w;
}

function renderPlayers() {
  const host = S.host === me;
  $('#players').innerHTML = S.players.map((p, i) => {
    const owned = Object.values(S.props).filter((pr) => pr.owner === p.id).length;
    const changed = lastCash[p.id] !== undefined && lastCash[p.id] !== p.cash;
    return `<div class="pl${i === S.turn ? ' turn' : ''}${p.bankrupt ? ' out' : ''}" data-pl="${p.id}" style="cursor:pointer" title="Click to see ${esc(p.name)}'s properties">
      ${avatar(p)}
      <span class="nm">${esc(p.name)}${p.id === me ? '<span class="badge">you</span>' : ''}${p.inJail ? '<span class="badge">jail</span>' : ''}${p.jailCards.length ? `<span class="badge" title="Get Out of Jail Free">🔑${p.jailCards.length}</span>` : ''}${!p.connected && !p.bankrupt ? '<span class="badge off">offline</span>' : ''}</span>
      <span class="muted" title="${owned} properties · net worth incl. property & buildings">worth ${money(netWorth(p))}</span>
      <span class="cash${p.cash < 0 ? ' neg' : ''}${changed ? (p.cash > lastCash[p.id] ? ' up' : ' down') : ''}">${money(p.cash)}</span>
      ${host && p.id !== me && !p.bankrupt && !p.connected && S.phase !== 'over' ? `<button class="btn small danger" data-kick="${p.id}" title="Remove offline player">Remove</button>` : ''}
    </div>`;
  }).join('');
  document.querySelectorAll('[data-pl]').forEach((row) => (row.onclick = (e) => { if (!e.target.closest('[data-kick]')) showPlayerProps(row.dataset.pl); }));
  document.querySelectorAll('[data-kick]').forEach((b) => (b.onclick = () => {
    if (confirm(`Remove ${P(b.dataset.kick).name}? Their properties go back to the bank.`)) act('kick', { id: b.dataset.kick });
  }));
}

function ownedBy(id) {
  return Object.keys(S.props).map(Number).filter((i) => S.props[i].owner === id).sort((a, b) => a - b);
}

function renderMyProps() {
  const list = ownedBy(me), p = myP();
  $('#tradeBtn').disabled = p.bankrupt || S.phase === 'over';
  const quit = p.bankrupt || S.phase === 'over' ? '' : `<div style="text-align:right;margin-top:8px"><button class="btn small danger" id="quitBtn" title="Leave the game by declaring bankruptcy">🏳️ Declare bankruptcy</button></div>`;
  const bindQuit = () => { const q = $('#quitBtn'); if (q) q.onclick = () => {
    const owe = p.cash < 0;
    if (confirm(`Declare bankruptcy and leave the game?\n\n${owe ? 'You are in debt, so your cash and properties go to the player you owe.' : 'Your properties go back to the bank.'} This can't be undone.`)) act('bankrupt');
  }; };
  if (!list.length) { $('#myProps').innerHTML = '<div class="muted">None yet. Click any space to see its deed.</div>' + quit; bindQuit(); return; }
  $('#myProps').innerHTML = list.map((i) => {
    const s = SPACES[i], pr = S.props[i];
    const sw = s.group ? GROUPS[s.group] : s.type === 'rail' ? '#333' : '#ccc';
    const canBuild = s.type === 'property' && !pr.mortgaged && pr.houses < 5 && SPACES.every((x, j) => x.group !== s.group || (S.props[j] && S.props[j].owner === me));
    const hs = pr.houses === 5 ? '🏨' : pr.houses ? '🏠' + pr.houses : '';
    return `<div class="mp${pr.mortgaged ? ' mort' : ''}"><span class="sw" style="background:${sw}"></span>
      <span class="nm" data-deed="${i}" style="cursor:pointer">${esc(s.name)}</span><span class="hs">${hs}</span>
      ${canBuild ? `<button class="btn small" data-build="${i}" title="Build for $${s.house}">+🏠</button>` : ''}
      ${pr.houses ? `<button class="btn small" data-sell="${i}" title="Sell for $${s.house / 2}">−🏠</button>` : ''}
      ${pr.mortgaged ? `<button class="btn small" data-unm="${i}" title="Costs $${Math.ceil(s.price / 2 * 1.1)}">Unmortgage</button>`
        : !pr.houses ? `<button class="btn small" data-mort="${i}" title="Get $${s.price / 2}">Mortgage</button>` : ''}
    </div>`;
  }).join('');
  const bind = (attr, type) => document.querySelectorAll(`#myProps [data-${attr}]`).forEach((b) => (b.onclick = () => act(type, { idx: +b.dataset[attr] })));
  $('#myProps').insertAdjacentHTML('beforeend', quit); bindQuit();
  bind('build', 'build'); bind('sell', 'sell'); bind('mort', 'mortgage'); bind('unm', 'unmortgage');
  document.querySelectorAll('#myProps [data-deed]').forEach((b) => (b.onclick = () => showDeed(+b.dataset.deed)));
}

function sideText(side) {
  const parts = side.props.map((i) => esc(SPACES[i].name));
  if (side.cash) parts.push(money(side.cash));
  if (side.jailCards) parts.push(`${side.jailCards} jail card${side.jailCards > 1 ? 's' : ''}`);
  return parts.join(', ') || '<span class="muted">nothing</span>';
}

function renderTrades() {
  const ts = S.trades.filter((t) => t.from === me || t.to === me);
  $('#tradesPanel').hidden = !ts.length;
  $('#trades').innerHTML = ts.map((t) => {
    const inc = t.to === me, other = P(inc ? t.from : t.to);
    return `<div class="trade"><b>${inc ? `${esc(other.name)} offers you` : `Your offer to ${esc(other.name)}`}</b>
      <div class="cols"><div><div class="muted">${inc ? 'You get' : 'You give'}</div>${sideText(t.give)}</div><div><div class="muted">${inc ? 'You give' : 'You get'}</div>${sideText(t.get)}</div></div>
      ${inc ? `<button class="btn small primary" data-acc="${t.id}">Accept</button> <button class="btn small" data-rej="${t.id}">Reject</button>` : `<button class="btn small" data-can="${t.id}">Cancel</button>`}
    </div>`;
  }).join('');
  document.querySelectorAll('[data-acc]').forEach((b) => (b.onclick = () => act('acceptTrade', { id: b.dataset.acc })));
  document.querySelectorAll('[data-rej]').forEach((b) => (b.onclick = () => act('rejectTrade', { id: b.dataset.rej })));
  document.querySelectorAll('[data-can]').forEach((b) => (b.onclick = () => act('cancelTrade', { id: b.dataset.can })));
}

function renderFeeds() {
  const L = $('#log');
  if (S.log.length !== lastLogLen || L.childElementCount === 0) {
    const atBottom = L.scrollTop + L.clientHeight >= L.scrollHeight - 30;
    L.innerHTML = S.log.map((e) => `<div class="${e.msg.startsWith('—') ? 'turnline' : ''}">${esc(e.msg)}</div>`).join('');
    if (atBottom || lastLogLen === 0) L.scrollTop = L.scrollHeight;
    lastLogLen = S.log.length;
  }
  const C = $('#chat');
  if (S.chat.length !== lastChatLen) {
    C.innerHTML = S.chat.map((m) => `<div><b style="color:${m.color}">${esc(m.name)}:</b> ${esc(m.text)}</div>`).join('');
    C.scrollTop = C.scrollHeight;
    if (tab !== 'chat' && lastChatLen !== 0) $('#chatDot').hidden = false;
    lastChatLen = S.chat.length;
  }
}

document.querySelectorAll('.tab').forEach((b) => (b.onclick = () => {
  tab = b.dataset.tab;
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b));
  $('#log').hidden = tab !== 'log'; $('#chatWrap').hidden = tab !== 'chat';
  if (tab === 'chat') { $('#chatDot').hidden = true; $('#chat').scrollTop = 1e9; $('#chatInput').focus(); }
}));
$('#chatForm').onsubmit = (e) => { e.preventDefault(); const v = $('#chatInput').value; if (v.trim()) socket.emit('chat', v); $('#chatInput').value = ''; };

// ---------- modals ----------
function openModal(html) {
  $('#modalBox').innerHTML = '<button class="close" aria-label="Close">×</button>' + html;
  $('#modal').hidden = false;
  $('#modalBox .close').onclick = closeModal;
}
function closeModal() { $('#modal').hidden = true; }
$('#modal').onclick = (e) => { if (e.target.id === 'modal') closeModal(); };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

function showDeed(i) {
  const s = SPACES[i], pr = S && S.props[i];
  let body = '';
  if (s.type === 'property') {
    body = `<table>
      <tr><td>Rent</td><td>$${s.rent[0]}</td></tr><tr><td>With full color set</td><td>$${s.rent[0] * 2}</td></tr>
      ${[1, 2, 3, 4].map((n) => `<tr><td>With ${n} house${n > 1 ? 's' : ''}</td><td>$${s.rent[n]}</td></tr>`).join('')}
      <tr><td>With hotel</td><td>$${s.rent[5]}</td></tr></table>
      <div class="foot">Houses $${s.house} each · Hotel $${s.house} + 4 houses<br>Mortgage value $${s.price / 2}</div>`;
  } else if (s.type === 'rail') {
    body = `<table>${[1, 2, 3, 4].map((n) => `<tr><td>Own ${n} railroad${n > 1 ? 's' : ''}</td><td>$${25 * 2 ** (n - 1)}</td></tr>`).join('')}</table><div class="foot">Mortgage value $100</div>`;
  } else if (s.type === 'utility') {
    body = '<div class="foot" style="padding-top:10px">Own 1 utility: rent is 4× the dice roll.<br>Own both: rent is 10× the dice roll.<br><br>Mortgage value $75</div>';
  } else {
    const desc = { go: 'Collect $200 every time you pass.', jail: 'Just visiting — unless you were sent here. Get out by rolling doubles, paying $50, or using a card. After 3 failed tries you pay $50 and move.', parking: 'Take a breather. Nothing happens here.', gotojail: 'Go directly to Jail. Do not pass GO.', fortune: 'Draw a Chance card.', community: 'Draw a Community Chest card.', tax: `Pay $${s.amount} to the bank.` };
    return openModal(`<h2>${esc(s.name)}</h2><p>${desc[s.type]}</p>`);
  }
  const owner = pr ? `<p style="text-align:center">Owned by <b style="color:${P(pr.owner).color}">${esc(P(pr.owner).name)}</b>${pr.mortgaged ? ' · <span class="warn">mortgaged</span>' : ''}${pr.houses ? ` · ${pr.houses === 5 ? 'hotel' : pr.houses + ' house(s)'}` : ''}</p>` : `<p style="text-align:center" class="muted">Unowned · price $${s.price}</p>`;
  openModal(`<div class="deed"><div class="head" style="--c:${s.group ? GROUPS[s.group] : '#eee'};${s.group && ['brown', 'darkblue', 'pink', 'red', 'green'].includes(s.group) ? 'color:#fff' : ''}"><small>Title deed</small>${esc(s.name)}</div>${body}</div>${S ? owner : ''}`);
}

$('#tradeBtn').onclick = () => {
  const others = S.players.filter((p) => p.id !== me && !p.bankrupt);
  if (!others.length) return toast('No one to trade with.');
  openModal(`<h2>Propose a trade</h2>
    <label>Trade with <select id="tWith">${others.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>
    <div class="trade-grid" id="tGrid"></div>
    <div class="modal-actions"><button class="btn" id="tCancel">Cancel</button><button class="btn primary" id="tSend">Send offer</button></div>`);
  const fill = () => {
    const them = P($('#tWith').value), mine = myP();
    const col = (pl, key) => `<div><h4>${pl.id === me ? 'You give' : `${esc(pl.name)} gives`}</h4>
      ${ownedBy(pl.id).map((i) => { const blocked = SPACES[i].group && SPACES.some((x, j) => x.group === SPACES[i].group && S.props[j] && S.props[j].houses);
        return `<label><input type="checkbox" data-side="${key}" value="${i}" ${blocked ? 'disabled title="Sell buildings in this set first"' : ''}>${esc(SPACES[i].name)}${S.props[i].mortgaged ? ' <span class="muted">(mortgaged)</span>' : ''}</label>`; }).join('') || '<div class="muted">No properties</div>'}
      <label>Cash <input type="number" min="0" max="${Math.max(0, pl.cash)}" value="0" id="${key}Cash"></label>
      ${pl.jailCards.length ? `<label>Jail cards <input type="number" min="0" max="${pl.jailCards.length}" value="0" id="${key}Jail"></label>` : ''}</div>`;
    $('#tGrid').innerHTML = col(mine, 'give') + col(them, 'get');
  };
  fill(); $('#tWith').onchange = fill;
  $('#tCancel').onclick = closeModal;
  $('#tSend').onclick = () => {
    const side = (k) => ({ props: [...document.querySelectorAll(`[data-side="${k}"]:checked`)].map((x) => +x.value), cash: +($(`#${k}Cash`).value || 0), jailCards: +(($(`#${k}Jail`) || {}).value || 0) });
    act('proposeTrade', { to: $('#tWith').value, give: side('give'), get: side('get') });
    closeModal();
  };
};

function showWinner() {
  if (showWinner.shown) return; showWinner.shown = true;
  const w = P(S.winner);
  openModal(`<div class="winner"><div class="trophy">🏆</div>${avatar(w, 'av big')}<h2>${esc(w.name)} wins!</h2><p>${w.id === me ? 'You bankrupted everyone. Ruthless.' : 'Better luck next time.'}</p><button class="btn primary" onclick="location.href=location.pathname">New game</button></div>`);
}


// ---------- rent challenges ----------
const GAMES = {
  rps: ['✊✋✌️', 'Rock Paper Scissors', 'Pick one. Rock beats scissors, scissors beats paper, paper beats rock.'],
  coin: ['🪙', 'Coin Flip', 'The challenger calls it in the air.'],
  dice: ['🎲', 'Dice Duel', 'Both roll one die. Higher wins.'],
  quickdraw: ['🤠', 'Quick Draw', 'Click the moment it says DRAW! Too early and you lose.'],
  math: ['🧮', 'Math Race', 'First correct answer wins. Wrong answers lock you out briefly.'],
  mash: ['👊', 'Tug of War', 'Mash the button (or Space) for 5 seconds. Most taps wins!'],
  balloon: ['🎈', 'Balloon Pump', 'Pump (or Space) to grow your balloon. Biggest wins — but it pops at a secret size!'],
  meter: ['🎯', 'Stop the Meter', 'Stop the marker (or Space) as close to the center as you can. One shot.'],
  memory: ['🧠', 'Memory Arrows', 'Memorize the arrows, then enter them (buttons or arrow keys). First correct wins.'],
  timer: ['⏱️', 'Perfect 5 Seconds', 'The clock hides after 1.5s. Stop it (or Space) as close to 5.00 as you can.']
};
const ARROW = { L: '⬅️', U: '⬆️', R: '➡️', D: '⬇️' };
const chLocal = {};                    // per challenge round: local stop/input state survives re-renders
const loc = (c) => (chLocal[c.id + ':' + c.round] = chLocal[c.id + ':' + c.round] || { mem: [] });
let tapBuf = 0;
setInterval(() => { if (tapBuf) { socket.emit('chTap', tapBuf); tapBuf = 0; } }, 90);
socket.on('chLive', (d) => {
  if (!S || !S.challenge || S.challenge.id !== d.id || S.challenge.round !== d.round) return;
  S.challenge.live = d.live; updateLive(S.challenge);
});
const RPS = { rock: '✊', paper: '✋', scissors: '✌️' };
const skew = () => (S && S.now ? S.now - (S.recvAt || Date.now()) : 0);
const localTime = (t) => t - skew();

function renderChallenge(A) {
  const c = S.challenge, role = me === c.payer ? 'payer' : me === c.owner ? 'owner' : null;
  const pay = P(c.payer), own = P(c.owner), [emo, title, rules] = GAMES[c.type];
  const nm = (r) => esc((r === 'payer' ? pay : own).name);
  const keepVal = $('#mathAns') ? $('#mathAns').value : '', hadFocus = document.activeElement && document.activeElement.id === 'mathAns';
  const spinning = Date.now() < localTime(c.startsAt);
  const fresh = renderChallenge.lastKey !== c.id + ':' + (spinning ? 's' : c.round);
  renderChallenge.lastKey = c.id + ':' + (spinning ? 's' : c.round);
  let h = `<div class="challenge${fresh ? ' enter' : ''}"><div class="ch-head">⚔️ Rent challenge · double or nothing</div>`;
  if (spinning) {
    h += `<div class="ch-spin" id="chSpin">🎰</div><div class="ch-title" id="chSpinName">Picking a game…</div>`;
  } else {
    h += `<div class="ch-title">${emo} ${title}${c.round > 1 ? ` <span class="badge">round ${c.round}</span>` : ''}</div>
      <div class="ch-vs"><span>${avatar(pay)} ${nm('payer')}</span><b>VS</b><span>${nm('owner')} ${avatar(own)}</span></div>
      <div class="ch-stakes"><span>${nm('payer')} wins: <b>pay $0</b></span><span>${nm('owner')} wins: <b>${money(c.amount * 2)}</b></span></div>`;
    const R = c.result;
    if (R) {
      h += resultView(c);
      const msg = R.winner === 'payer' ? `🎉 ${nm('payer')} wins — no rent!` : R.winner === 'owner' ? `💸 ${nm('owner')} wins — double rent!` : R.winner === 'tie' ? '🤝 Tie! Going again…' : `⏱️ Called off — normal rent (${money(c.amount)})`;
      h += `<div class="ch-detail">${esc(R.detail)}</div><div class="ch-result ${R.winner}">${msg}</div>`;
    } else {
      h += `<div class="muted small">${rules}</div>` + gameView(c, role);
      h += `<div class="muted small">⏱️ <span id="chCount"></span></div>`;
    }
  }
  h += '</div>';
  A.innerHTML = h;
  A.querySelectorAll('[data-ch]').forEach((b) => (b.onclick = () => act('chMove', { value: b.dataset.ch })));
  const tb = $('#tapBtn');
  if (tb) tb.onpointerdown = (e) => { e.preventDefault(); chTapLocal(c); };
  const sb = $('#stopBtn');
  if (sb) sb.onclick = () => chStop(c);
  A.querySelectorAll('[data-mem]').forEach((b) => (b.onclick = () => memKey(c, b.dataset.mem)));
  if (c.live) updateLive(c);
  const mi = $('#mathAns');
  if (mi) {
    mi.value = keepVal; if (hadFocus || role) mi.focus();
    const go = () => { if (mi.value.trim() !== '') act('chMove', { value: +mi.value }); mi.value = ''; };
    mi.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    $('#mathGo').onclick = go;
  }
  // ticking: spin reel, countdown, quick-draw signal
  clearInterval(renderCenter.chTick);
  let spunTo = 0;
  renderCenter.chTick = setInterval(() => {
    if (!S || S.phase !== 'challenge' || !S.challenge || S.challenge.id !== c.id) return clearInterval(renderCenter.chTick);
    const now = Date.now();
    if (spinning) {
      if (now >= localTime(c.startsAt)) { clearInterval(renderCenter.chTick); return renderCenter(); }
      const keys = Object.keys(GAMES); const k = keys[spunTo++ % keys.length];
      if ($('#chSpin')) { $('#chSpin').textContent = GAMES[k][0]; $('#chSpinName').textContent = GAMES[k][1]; }
      return;
    }
    const cd = $('#chCount'); if (cd) cd.textContent = Math.max(0, Math.ceil((localTime(c.deadline) - now) / 1000)) + 's';
    const go = localTime(c.goAt), gc = $('#goCount');
    if (gc && c.type !== 'quickdraw') {
      const left = go - now;
      gc.textContent = left > 0 ? Math.ceil(left / 500) > 2 ? '3' : Math.ceil(left / 500) > 1 ? '2' : '1' : (c.endAt && now < localTime(c.endAt) ? ((localTime(c.endAt) - now) / 1000).toFixed(1) + 's' : now - go < 700 ? 'GO!' : '');
      gc.classList.toggle('hot', left <= 0 && now - go < 700);
    }
    const mk = $('#meterMark');
    if (mk && c.type === 'meter' && loc(c).stopped === undefined && now >= go) mk.style.left = meterPos(now - go) * 100 + '%';
    const ck = $('#clock');
    if (ck && c.type === 'timer' && loc(c).stopped === undefined) { const t = Math.max(0, (now - go) / 1000); ck.textContent = now < go ? '0.00' : t < 1.5 ? t.toFixed(2) : '?.??'; ck.classList.toggle('hidden-t', t >= 1.5); }
    const ms = $('#memSeq');
    if (ms && c.type === 'memory') { const show = now >= go && now < go + 2600; const want = show ? 'show' : 'hide'; if (ms.dataset.st !== want) { ms.dataset.st = want; ms.innerHTML = [...c.seq].map((k) => `<span>${show ? ARROW[k] : '❔'}</span>`).join(''); } }
    const db = $('#drawSig');
    if (db && c.goAt && now >= localTime(c.goAt) && !db.classList.contains('go')) { db.classList.add('go'); db.textContent = 'DRAW!'; }
  }, 90);
}

function gameView(c, role) {
  const pk = c.picks || {};
  const status = (r) => `<span class="${pk[r] !== undefined ? 'ok' : ''}">${esc(P(r === 'payer' ? c.payer : c.owner).name)}: ${pk[r] !== undefined ? '✓' : '…'}</span>`;
  switch (c.type) {
    case 'rps':
      if (role && pk[role] === undefined) return `<div class="ch-btns">${Object.entries(RPS).map(([k, e]) => `<button class="btn big-emoji" data-ch="${k}">${e}<small>${k}</small></button>`).join('')}</div>`;
      return `<div class="ch-status">${role ? 'Locked in! Waiting for your opponent…<br>' : ''}${status('payer')} ${status('owner')}</div>`;
    case 'coin':
      if (role === 'payer') return '<div class="ch-btns"><button class="btn big-emoji" data-ch="heads">🙂<small>heads</small></button><button class="btn big-emoji" data-ch="tails">🦅<small>tails</small></button></div>';
      return `<div class="ch-status"><span class="coin-spin">🪙</span><br>${esc(P(c.payer).name)} is calling it…</div>`;
    case 'dice': {
      const die = (r) => `<div class="ch-die">${pk[r] ? `<span class="mini-die">${dieHTML(pk[r])}</span>` : '<span class="mini-die q">?</span>'}<div>${esc(P(r === 'payer' ? c.payer : c.owner).name)}</div></div>`;
      return `<div class="ch-dice">${die('payer')}${die('owner')}</div>${role && !pk[role] ? '<button class="btn primary" data-ch="roll">🎲 Roll</button>' : ''}`;
    }
    case 'quickdraw':
      if (role) return `<button class="draw-sig" id="drawSig" data-ch="draw">Wait for it…</button>`;
      return `<div class="draw-sig spect" id="drawSig">Wait for it…</div>`;
    case 'mash':
      return `<div class="go-count" id="goCount"></div><div class="rope"><div class="knot" id="knot">🎀</div></div><div class="rope-names"><span>⬅ ${esc(P(c.payer).name)}</span><span>${esc(P(c.owner).name)} ➡</span></div>
        <div class="ch-status" id="liveTxt"></div>${role ? '<button class="draw-sig mash" id="tapBtn">MASH! 👊</button>' : ''}`;
    case 'balloon': {
      const b = (r) => `<div class="bal"><div class="bal-b" id="bal-${r}">🎈</div><div>${esc(P(r === 'payer' ? c.payer : c.owner).name)}</div><div class="muted small" id="baln-${r}">0</div></div>`;
      return `<div class="go-count" id="goCount"></div><div class="bal-row">${b('payer')}${b('owner')}</div>${role ? '<button class="draw-sig pump" id="tapBtn">PUMP 🎈</button>' : ''}`;
    }
    case 'meter': {
      const L = loc(c), done = role && (L.stopped !== undefined || pk[role] !== undefined);
      return `<div class="go-count" id="goCount"></div><div class="meter"><div class="meter-zone"></div><div class="meter-mark" id="meterMark" ${L.stopped !== undefined ? `style="left:${L.stopped * 100}%"` : ''}></div></div>
        ${role && !done ? '<button class="draw-sig go-btn" id="stopBtn" data-act="meter">STOP!</button>' : `<div class="ch-status">${role ? 'Stopped! Waiting…<br>' : ''}${status('payer')} ${status('owner')}</div>`}`;
    }
    case 'timer': {
      const L = loc(c), done = role && (L.stopped !== undefined || pk[role] !== undefined);
      return `<div class="go-count" id="goCount"></div><div class="clock" id="clock">0.00</div>
        ${role && !done ? '<button class="draw-sig go-btn" id="stopBtn" data-act="timer">STOP at 5.00</button>' : `<div class="ch-status">${role && L.stopped ? `You stopped at ${L.stopped.toFixed(2)}s<br>` : ''}${status('payer')} ${status('owner')}</div>`}`;
    }
    case 'memory': {
      const L = loc(c);
      return `<div class="go-count" id="goCount"></div><div class="mem-seq" id="memSeq">${'<span>❔</span>'.repeat(5)}</div>
        ${role ? `<div class="mem-in" id="memIn">${[0, 1, 2, 3, 4].map((i) => `<span>${L.mem[i] ? ARROW[L.mem[i]] : '·'}</span>`).join('')}</div>
        <div class="ch-btns arrows">${Object.entries(ARROW).map(([k, e]) => `<button class="btn" data-mem="${k}">${e}</button>`).join('')}</div>` : '<div class="ch-status">Racing…</div>'}`;
    }
    case 'math':
      return `<div class="ch-q">${esc(c.question)} = ?</div>${role ? '<div class="row"><input id="mathAns" type="number" inputmode="numeric" autocomplete="off" placeholder="Answer"><button class="btn primary" id="mathGo">Go</button></div>' : '<div class="ch-status">Racing…</div>'}`;
  }
  return '';
}

function resultView(c) {
  const pk = c.picks || {};
  if (c.type === 'rps' && pk.payer && pk.owner) return `<div class="ch-reveal"><span class="pop-in">${RPS[pk.payer]}</span><span class="vs">vs</span><span class="pop-in d2">${RPS[pk.owner]}</span></div>`;
  if (c.type === 'coin' && pk.flip) return `<div class="ch-reveal"><span class="coin-flip">${pk.flip === 'heads' ? '🙂' : '🦅'}</span></div>`;
  if (c.type === 'meter' && pk.payer !== undefined && pk.owner !== undefined) return `<div class="meter"><div class="meter-zone"></div><div class="meter-mark pc" style="left:${pk.payer * 100}%;--pc:${P(c.payer).color}"></div><div class="meter-mark pc" style="left:${pk.owner * 100}%;--pc:${P(c.owner).color}"></div></div>`;
  if (c.type === 'balloon' && c.live) return `<div class="bal-row">${['payer', 'owner'].map((r) => `<div class="bal"><div class="bal-b" style="transform:scale(${c.live[r].popped ? 1.4 : 1 + c.live[r].n * 0.045})">${c.live[r].popped ? '💥' : '🎈'}</div></div>`).join('')}</div>`;
  if (c.type === 'dice' && pk.payer && pk.owner) return `<div class="ch-dice"><div class="ch-die"><span class="mini-die pop-in">${dieHTML(pk.payer)}</span></div><div class="ch-die"><span class="mini-die pop-in d2">${dieHTML(pk.owner)}</span></div></div>`;
  return '';
}


// ---- action-game helpers ----
const METER_PERIOD = 1100;
function meterPos(t) { const x = (t % METER_PERIOD) / METER_PERIOD; return x < 0.5 ? x * 2 : 2 - x * 2; }
function chRole(c) { return me === c.payer ? 'payer' : me === c.owner ? 'owner' : null; }
function chTapLocal(c) {
  const now = Date.now();
  if (!chRole(c) || c.result || now < localTime(c.goAt) || (c.endAt && now > localTime(c.endAt))) return;
  if (c.live && c.live[chRole(c)].popped) return;
  tapBuf++;
  const b = $('#tapBtn'); if (b) { b.classList.remove('tap'); void b.offsetWidth; b.classList.add('tap'); }
}
function chStop(c) {
  const role = chRole(c), L = loc(c), now = Date.now(), go = localTime(c.goAt);
  if (!role || c.result || L.stopped !== undefined || now < go) return;
  if (c.type === 'meter') { L.stopped = meterPos(now - go); act('chMove', { value: L.stopped }); }
  if (c.type === 'timer') { L.stopped = (now - go) / 1000; act('chMove', { value: L.stopped }); }
  renderCenter();
}
function memKey(c, k) {
  const L = loc(c); if (!chRole(c) || c.result || Date.now() < localTime(c.goAt) + 2600) return;
  L.mem.push(k);
  if (L.mem.length === 5) { act('chMove', { value: L.mem.join('') }); L.mem = []; }
  const mi = $('#memIn'); if (mi) mi.innerHTML = [0, 1, 2, 3, 4].map((i) => `<span>${L.mem[i] ? ARROW[L.mem[i]] : '·'}</span>`).join('');
}
function updateLive(c) {
  if (!c.live) return;
  const a = c.live.payer, b = c.live.owner;
  if (c.type === 'mash') {
    const k = $('#knot'); if (k) k.style.left = Math.max(4, Math.min(96, 50 - (a.n - b.n) * 2.2)) + '%';
    const t = $('#liveTxt'); if (t) t.textContent = `${a.n} — ${b.n}`;
  }
  if (c.type === 'balloon') ['payer', 'owner'].forEach((r) => {
    const el = $('#bal-' + r), n = $('#baln-' + r), L = c.live[r];
    if (el) { el.textContent = L.popped ? '💥' : '🎈'; el.style.transform = `scale(${L.popped ? 1.4 : 1 + L.n * 0.045})`; el.classList.toggle('popped', L.popped); }
    if (n) n.textContent = L.popped ? 'POPPED!' : `${L.n} pumps`;
  });
}
document.addEventListener('keydown', (e) => {
  if (!S || S.phase !== 'challenge' || !S.challenge || e.repeat) return;
  const tag = document.activeElement && document.activeElement.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  const c = S.challenge;
  if (e.code === 'Space') {
    if (['mash', 'balloon'].includes(c.type)) { e.preventDefault(); chTapLocal(c); }
    else if (['meter', 'timer'].includes(c.type)) { e.preventDefault(); chStop(c); }
    else if (c.type === 'quickdraw' && chRole(c) && !c.result) { e.preventDefault(); act('chMove', { value: 'draw' }); }
  }
  const map = { ArrowLeft: 'L', ArrowUp: 'U', ArrowRight: 'R', ArrowDown: 'D' };
  if (c.type === 'memory' && map[e.key]) { e.preventDefault(); memKey(c, map[e.key]); }
});


// ---------- player property viewer (click a name in the Players panel) ----------
function showPlayerProps(id) {
  const p = P(id); if (!p) return;
  const list = ownedBy(id);
  const tag = (text, bg, fg) => `<span style="font-size:11px;font-weight:700;padding:2px 7px;border-radius:10px;background:${bg};color:${fg};white-space:nowrap">${text}</span>`;
  const mortN = list.filter((i) => S.props[i].mortgaged).length;
  const rows = list.map((i) => {
    const s = SPACES[i], pr = S.props[i];
    const sw = s.group ? GROUPS[s.group] : s.type === 'rail' ? '#333' : '#ccc';
    const fullSet = s.group && SPACES.every((x, j) => x.group !== s.group || (S.props[j] && S.props[j].owner === id));
    let kind = s.type === 'rail' ? 'Railroad' : s.type === 'utility' ? 'Utility' : '';
    if (kind && s.name.includes(kind)) kind = '';
    const status = pr.mortgaged ? tag('Mortgaged', '#ffe3e3', '#c92a2a') : tag('Unmortgaged', '#d3f9d8', '#1e8e3e');
    const bld = pr.houses === 5 ? tag('🏨 Hotel', '#fff3bf', '#8a6d10') : pr.houses ? tag(`🏠 ${pr.houses} house${pr.houses > 1 ? 's' : ''}`, '#fff3bf', '#8a6d10') : '';
    return `<div class="mp${pr.mortgaged ? ' mort' : ''}" style="gap:8px;padding:6px 0">
      <span class="sw" style="background:${sw}"></span>
      <span class="nm" data-pdeed="${i}" style="cursor:pointer">${esc(s.name)}${kind ? ` <span class="muted" style="font-size:11px">${kind}</span>` : ''}</span>
      ${fullSet ? tag('Full set', '#e7f5ff', '#1971c2') : ''}${bld}${status}</div>`;
  }).join('');
  openModal(`<div style="display:flex;align-items:center;gap:12px;margin-bottom:8px">${avatar(p, 'av big')}<div>
      <h2 style="margin:0">${esc(p.name)}${p.bankrupt ? ' <span class="badge off">bankrupt</span>' : ''}</h2>
      <div class="muted">${money(p.cash)} cash · worth ${money(netWorth(p))}${p.jailCards.length ? ` · 🔑 ${p.jailCards.length} Get Out of Jail card${p.jailCards.length > 1 ? 's' : ''}` : ''}${p.inJail ? ' · in Jail' : ''}</div></div></div>
    <div style="font-weight:700;margin:10px 0 4px">${list.length} propert${list.length === 1 ? 'y' : 'ies'}${list.length ? ` · ${list.length - mortN} unmortgaged · ${mortN} mortgaged` : ''}</div>
    ${rows || '<div class="muted">No properties yet.</div>'}
    <div class="muted small" style="margin-top:10px">Click a property name to see its title deed.</div>`);
  document.querySelectorAll('[data-pdeed]').forEach((el) => (el.onclick = () => showDeed(+el.dataset.pdeed)));
}
