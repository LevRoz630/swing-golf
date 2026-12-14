// Owner: server-phone. Phone page: identity, join, render PhoneState, buttons, wake lock, haptics.
// See SPEC.md sections 4.2 and 4.4. The phone never decides game state.

import { BUTTON, SCREEN, ERROR, WS_PATH } from '../shared/protocol.js';
import { STORAGE } from '../shared/constants.js';
import { createSensors } from './sensors.js';
import { createPhoneLink } from './phone-link.js';

const $ = (id) => document.getElementById(id);
const now = () => performance.now();

// ---------------------------------------------------------------- storage and identity

const ls = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode or full */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* same */ } },
};

function cookieGet(name) {
  const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : null;
}
function cookieSet(name, value) {
  document.cookie = `${name}=${encodeURIComponent(value)}; Max-Age=31536000; Path=/; Secure; SameSite=Lax`;
}

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// The id is made once and never changes. It is kept in two places in case one is cleared.
function loadPlayerId() {
  let id = ls.get(STORAGE.PLAYER_ID) || cookieGet('swinggolf_pid');
  if (!id || !/^[A-Za-z0-9_.:-]{4,80}$/.test(id)) id = uuid();
  ls.set(STORAGE.PLAYER_ID, id);
  cookieSet('swinggolf_pid', id);
  return id;
}

function loadCalibration() {
  try { return JSON.parse(ls.get(STORAGE.CALIBRATION) || 'null'); } catch { return null; }
}

const cleanCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);

const playerId = loadPlayerId();
let name = ls.get(STORAGE.PLAYER_NAME) || '';
let code = cleanCode(new URLSearchParams(location.search).get('c')) || cleanCode(ls.get(STORAGE.LAST_CODE));

// ---------------------------------------------------------------- transports

function wsTransport(cb) {
  const ws = new WebSocket(`wss://${location.host}${WS_PATH}`);
  let opened = false;
  let done = false;
  const finish = (code) => {
    if (done) return;
    done = true;
    clearTimeout(openTimer);
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    try { ws.close(); } catch { /* gone */ }
    cb.close(code, opened);
  };
  const openTimer = setTimeout(() => finish(0), 5000);
  ws.onopen = () => { opened = true; clearTimeout(openTimer); cb.open(); };
  ws.onmessage = (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    cb.msg(m);
  };
  ws.onclose = (ev) => finish(ev.code);
  ws.onerror = () => { /* onclose follows */ };
  return {
    send(obj) {
      if (ws.readyState !== 1) return false;
      try { ws.send(JSON.stringify(obj)); return true; } catch { return false; }
    },
    close() {
      done = true;
      clearTimeout(openTimer);
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try { ws.close(); } catch { /* gone */ }
    },
  };
}

// Fallback: Server-Sent Events down, POST up (SPEC 4.5).
function sseTransport(cb) {
  const pid = encodeURIComponent(playerId);
  const es = new EventSource(`/api/phone/events?pid=${pid}`);
  let opened = false;
  let done = false;
  let queue = [];
  let posting = false;
  const finish = (code) => {
    if (done) return;
    done = true;
    es.close();
    cb.close(code, opened);
  };
  es.onopen = () => { opened = true; cb.open(); };
  es.onmessage = (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    cb.msg(m);
  };
  es.addEventListener('close', (ev) => finish(Number(ev.data) || 0));
  es.onerror = () => finish(0);               // our own backoff reconnects, not EventSource
  async function pump() {
    if (posting) return;
    posting = true;
    while (queue.length && !done) {
      const batch = queue;
      queue = [];
      try {
        const r = await fetch(`/api/phone/send?pid=${pid}`, { method: 'POST', body: JSON.stringify(batch), headers: { 'Content-Type': 'text/plain' }, cache: 'no-store' });
        if (!r.ok) { finish(0); break; }
      } catch { finish(0); break; }
    }
    posting = false;
  }
  return {
    send(obj) {
      if (done || !opened) return false;
      queue.push(obj);
      pump();
      return true;
    },
    close() { done = true; es.close(); },
  };
}

async function fetchInfo() {
  try {
    const r = await fetch('/api/info', { cache: 'no-store' });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

// ---------------------------------------------------------------- link, sensors, wake lock

function savedTransport() {
  try { return sessionStorage.getItem('swinggolf.transport') === 'sse' ? 'sse' : 'ws'; } catch { return 'ws'; }
}

const link = createPhoneLink({
  playerId,
  ua: navigator.userAgent.slice(0, 160),
  now,
  startKind: savedTransport(),
  makeTransport: (kind, cb) => (kind === 'sse' ? sseTransport(cb) : wsTransport(cb)),
  probe: async () => !!(await fetchInfo()),
});
link.on('transport', (kind) => { try { sessionStorage.setItem('swinggolf.transport', kind); } catch { /* fine */ } });

let wakeLock = null;
let wakeHeld = false;

const sensors = createSensors({
  onBatch: (samples, rateHz) => link.sendSamples(samples, rateHz),
  onStatus: () => { reportSensors(); render(); },
});

function reportSensors() {
  link.sendSensorStatus({ ...sensors.status, wakeLock: wakeHeld });
}

// Keep the screen on. A locked screen stops the sensors and drops the socket.
async function requestWake() {
  if (!('wakeLock' in navigator) || wakeHeld || document.visibilityState !== 'visible') return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeHeld = true;
    wakeLock.addEventListener('release', () => { wakeHeld = false; wakeLock = null; reportSensors(); });
  } catch {
    wakeHeld = false;
  }
  reportSensors();
}

function vibrate(pattern) {
  try { if (navigator.vibrate) navigator.vibrate(pattern); } catch { /* not supported, for example iOS */ }
}

// ---------------------------------------------------------------- view state

let view = 'join';            // 'join' | 'full' | 'play'
let joinMsg = '';
let fullSeats = [];
let fullKey = '';
let fullTimer = null;
let otherCode = null;         // a newer game on this laptop, offered when ours has no host
let startedAt = 0;

function showJoin(message) {
  view = 'join';
  joinMsg = message || '';
  clearInterval(fullTimer);
  $('code').value = code || '';
  $('name').value = name || '';
  if (!code) fetchInfo().then((info) => { if (info && info.code && !$('code').value) $('code').value = info.code; });
  render();
}

function doJoin() {
  startedAt = now();
  view = 'play';
  ls.set(STORAGE.PLAYER_NAME, name);
  link.join({ code, name, calibration: loadCalibration() });
  render();
  setTimeout(render, 800);             // show the motion sheet if no data came
}

link.on('welcome', (msg) => {
  view = 'play';
  clearInterval(fullTimer);
  otherCode = null;
  code = msg.code;
  name = msg.name || name;
  ls.set(STORAGE.LAST_CODE, code);
  ls.set(STORAGE.PLAYER_NAME, name);
  if (msg.calibration) ls.set(STORAGE.CALIBRATION, JSON.stringify(msg.calibration));
  try { history.replaceState(null, '', `/phone.html?c=${code}`); } catch { /* fine */ }
  render();
});

link.on('calibration', (cal) => ls.set(STORAGE.CALIBRATION, JSON.stringify(cal)));
link.on('haptic', (msg) => vibrate(Array.isArray(msg.pattern) ? msg.pattern.slice(0, 12) : [40]));
link.on('armed', (on) => { sensors.setArmed(on); if (on) requestWake(); });
link.on('state', render);
link.on('change', render);

link.on('kicked', () => {
  ls.del(STORAGE.LAST_CODE);
  code = '';
  try { history.replaceState(null, '', '/phone.html'); } catch { /* fine */ }
  showJoin('Seat freed.');
});

link.on('error', (msg) => {
  if (msg.code === ERROR.NO_SESSION) {
    ls.del(STORAGE.LAST_CODE);
    const tried = code;
    code = '';
    // The laptop may have started a new game. Offer its code.
    fetchInfo().then((info) => {
      if (info && info.code && info.code !== tried) code = info.code;
      showJoin(info && info.code && info.code !== tried ? 'That game ended. Join the new one.' : 'No game with that code.');
    });
  } else if (msg.code === ERROR.SESSION_FULL || msg.code === ERROR.SEAT_TAKEN) {
    view = 'full';
    fullSeats = Array.isArray(msg.seats) ? msg.seats : fullSeats;
    clearInterval(fullTimer);
    fullTimer = setInterval(() => { if (view === 'full') link.hello(); }, 3000);   // a seat may be freed on the laptop
    render();
  } else if (msg.code === ERROR.VERSION) {
    showJoin('Reload the page. The game was updated.');
  }
});

// With no laptop on our game for a while, look for a newer game on the same laptop.
setInterval(async () => {
  const st = link.status;
  if (view !== 'play' || !st.seated || st.hostConnected) { if (otherCode) { otherCode = null; render(); } return; }
  const info = await fetchInfo();
  const next = info && info.code && info.code !== code ? info.code : null;
  if (next !== otherCode) { otherCode = next; render(); }
}, 5000);

// ---------------------------------------------------------------- render

function setHidden(el, hidden) { if (el.hidden !== hidden) el.hidden = hidden; }
function setText(el, text) { if (el.textContent !== text) el.textContent = text; }

function renderFull() {
  const key = JSON.stringify(fullSeats);
  if (key === fullKey) return;
  fullKey = key;
  const box = $('fullSeats');
  box.textContent = '';
  for (const s of fullSeats) {
    const row = document.createElement('div');
    row.className = 'seatRow';
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = s.name || `Player ${s.seat}`;
    row.appendChild(nm);
    if (s.connected) {
      const t = document.createElement('span');
      t.className = 'dim';
      t.textContent = 'In use';
      row.appendChild(t);
    } else {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'primary';
      b.textContent = 'Take this seat';
      b.addEventListener('click', () => { sensors.enable(); requestWake(); link.claim(s.seat); });
      row.appendChild(b);
    }
    box.appendChild(row);
  }
}

function render() {
  const st = link.status;
  const state = link.state;
  const armed = view === 'play' && st.armed;
  const online = st.seated;

  // Connection bar
  let conn = 'Connected.';
  let dot = 'on';
  if (view === 'join') { conn = 'Not joined.'; dot = 'wait'; }
  else if (st.socket === 'replaced') { conn = 'Open in another tab. Tap to use this one.'; dot = 'off'; }
  else if (view === 'full') { conn = 'No free seat.'; dot = 'wait'; }
  else if (!online) { conn = st.socket === 'connecting' ? 'Connecting.' : 'Reconnecting.'; dot = 'off'; }
  else if (!st.hostConnected) { conn = 'Waiting for the laptop.'; dot = 'wait'; }
  setText($('conn'), conn);
  $('dot').className = `dot ${dot}`;
  setText($('who'), view === 'play' && st.seat ? `${st.name} · Seat ${st.seat}` : '');

  const accent = state && typeof state.accent === 'string' && state.accent.length < 40 ? state.accent : '';
  if (accent) document.documentElement.style.setProperty('--accent', accent);
  else document.documentElement.style.removeProperty('--accent');

  setHidden($('join'), view !== 'join');
  setHidden($('full'), view !== 'full');
  // While armed the dark board takes the place of the controls. The bar and the safety line stay.
  setHidden($('play'), view !== 'play' || armed);
  setHidden($('armed'), !armed);

  if (view === 'join') {
    setText($('joinMsg'), joinMsg);
    setHidden($('joinMsg'), !joinMsg);
  }
  if (view === 'full') renderFull(); else fullKey = '';

  // Motion sheet: shown until motion data flows. It works even while armed, or a reloaded
  // iPhone could never be switched on again.
  const motion = sensors.status.motion;
  const wantTap = view === 'play' && motion === 'pending' && sensors.needsTap && now() - startedAt > 700;
  setHidden($('motion'), !wantTap);

  if (view !== 'play') return;

  const buttons = state && Array.isArray(state.buttons) ? state.buttons : [];
  const screen = state ? state.screen : '';
  const title = state ? String(state.title || '') : `You are in, ${st.name || name}.`;
  const lines = state ? (Array.isArray(state.lines) ? state.lines.slice(0, 4) : []) : [st.seat ? `Seat ${st.seat}.` : '', 'Look at the laptop.'];

  setText($('title'), title);
  const ul = $('lines');
  const want = lines.map((l) => String(l)).filter(Boolean);
  if (ul.dataset.key !== want.join('\n')) {
    ul.dataset.key = want.join('\n');
    ul.textContent = '';
    for (const l of want) { const li = document.createElement('li'); li.textContent = l; ul.appendChild(li); }
  }
  setHidden($('grip'), !(screen === SCREEN.TURN || screen === SCREEN.CALIBRATE));

  let note = '';
  if (motion === 'denied') note = 'Motion is blocked. Allow motion access for this site, then reload.';
  else if (motion === 'unsupported') note = 'This device has no motion sensor.';
  else if (motion === 'granted' && !sensors.status.hasGyro) note = 'This phone has no gyroscope. Swings will be less exact.';
  setText($('motionNote'), note);
  setHidden($('motionNote'), !note);

  setText($('switch'), otherCode ? `Join game ${otherCode}` : '');
  setHidden($('switch'), !otherCode);

  setHidden($('clubRow'), !buttons.includes(BUTTON.CLUB));
  setText($('clubName'), state && state.club ? String(state.club.name || state.club.id || '') : '');
  setHidden($('aimRow'), !buttons.includes(BUTTON.AIM));
  setHidden($('ok'), !buttons.includes(BUTTON.OK));
  setHidden($('ready'), !buttons.includes(BUTTON.READY));
  for (const b of $('controls').querySelectorAll('button')) b.disabled = !online;

  if (armed) {
    setText($('armedTitle'), title || 'Swing when ready.');
    let n = '';
    if (!online) n = 'Reconnecting.';
    else if (motion !== 'granted') n = 'Motion is off.';
    setText($('armedNote'), n);
  }
}

// ---------------------------------------------------------------- input

function press(id, value) {
  if (link.press(id, value)) vibrate(12);
}

function tapButton(el, id) {
  el.addEventListener('click', () => { requestWake(); press(id, null); });
}

// Two-sided buttons: one press on touch, then 8 presses per second while held.
function holdButton(el, id, value) {
  let delay = null;
  let repeat = null;
  const stop = () => {
    clearTimeout(delay);
    clearInterval(repeat);
    delay = repeat = null;
    el.classList.remove('down');
  };
  el.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    stop();
    el.classList.add('down');
    try { el.setPointerCapture(ev.pointerId); } catch { /* fine */ }
    requestWake();
    press(id, value);
    delay = setTimeout(() => { repeat = setInterval(() => press(id, value), 125); }, 350);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(type, stop);
  document.addEventListener('visibilitychange', stop);
  link.on('armed', stop);
}

tapButton($('ready'), BUTTON.READY);
tapButton($('ok'), BUTTON.OK);
holdButton($('aimLeft'), BUTTON.AIM, -1);
holdButton($('aimRight'), BUTTON.AIM, +1);
holdButton($('clubLonger'), BUTTON.CLUB, -1);
holdButton($('clubShorter'), BUTTON.CLUB, +1);

$('start').addEventListener('click', () => {
  // Permission must be asked inside this tap (iOS).
  sensors.enable().then(() => { reportSensors(); render(); });
  requestWake();
  const c = cleanCode($('code').value);
  const n = $('name').value.replace(/\s+/g, ' ').trim().slice(0, 16);
  if (c.length !== 4) { joinMsg = 'Type the 4 character code shown on the laptop.'; render(); return; }
  if (!n) { joinMsg = 'Type your name.'; render(); return; }
  code = c;
  name = n;
  joinMsg = '';
  doJoin();
});
for (const el of [$('code'), $('name')]) {
  el.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); el.blur(); if (el.id === 'code') $('name').focus(); } });
}

$('motionBtn').addEventListener('click', () => {
  startedAt = now();
  sensors.enable().then(() => { reportSensors(); render(); });
  requestWake();
  setTimeout(render, 800);
});

$('switch').addEventListener('click', () => {
  if (!otherCode) return;
  code = otherCode;
  otherCode = null;
  link.join({ code, name });
  render();
});

$('bar').addEventListener('click', () => { requestWake(); link.wake({ force: link.status.socket !== 'open' }); });

// The first tap anywhere also asks for the wake lock.
document.addEventListener('pointerdown', () => { requestWake(); }, { passive: true });
document.addEventListener('contextmenu', (ev) => ev.preventDefault());
document.addEventListener('gesturestart', (ev) => ev.preventDefault());
// While armed every touch is ignored, except the motion sheet.
for (const type of ['touchstart', 'touchmove', 'touchend']) {
  $('armed').addEventListener(type, (ev) => ev.preventDefault(), { passive: false });
}

// ---------------------------------------------------------------- coming back

let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { hiddenAt = now(); return; }
  // Back from a locked screen or another app. The old socket may be dead without saying so.
  const away = hiddenAt ? now() - hiddenAt : 0;
  requestWake();
  link.wake({ force: away > 1500 });
  render();
});
window.addEventListener('pageshow', (ev) => { requestWake(); link.wake({ force: !!ev.persisted }); });
window.addEventListener('online', () => link.wake({ force: true }));

// ---------------------------------------------------------------- boot

sensors.start();                       // enough on Android, and on iOS when motion was allowed before
if (name && code.length === 4) {
  doJoin();                            // a reload or a new scan: straight back to the same seat, no tap needed
} else {
  showJoin('');
}
