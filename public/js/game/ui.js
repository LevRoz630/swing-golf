// Owner: game-ui. All DOM of the host page: lobby, HUD, shot panel, scorecard, debug panel.
// The game calls these methods and never touches the DOM itself. The markup is in index.html.

import qrcode from '/vendor/qrcode/qrcode.mjs';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const show = (el, on) => el.classList.toggle('hidden', !on);
const rows = (list) => list.map((r) => `<div class="num"><span>${esc(r.label)}</span><b>${esc(r.value)}</b></div>`).join('');

function qrSvg(text) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + 2} ${r + 2}h1v1h-1z`;
  return `<svg viewBox="0 0 ${n + 4} ${n + 4}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

export function createUi() {
  const ui = { handlers: {} };
  let lastJoin = null;
  let shotNumbers = null;
  let shotCompact = true;
  let shotDetail = false;
  let toastTimer = null;
  let quitArmed = null;
  const call = (name, ...a) => { const f = ui.handlers[name]; if (f) f(...a); };

  document.body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const seat = Number(b.dataset.seat);
    const act = b.dataset.act;
    if (act === 'kick') call('kick', seat);
    else if (act === 'calibrate') call('calibrate', seat);
    else if (act === 'mode') call('pickMode', b.dataset.id);
    else if (act === 'cancel-cal') call('cancelCalibrate');
    b.blur();
  });
  $('new-session').addEventListener('click', (e) => { call('newSession'); e.target.blur(); });
  $('quit').addEventListener('click', () => {
    const q = $('quit');
    if (quitArmed) { clearTimeout(quitArmed); quitArmed = null; q.textContent = 'Lobby'; q.blur(); call('quit'); return; }
    q.textContent = 'Click again to end.';
    quitArmed = setTimeout(() => { quitArmed = null; q.textContent = 'Lobby'; }, 3000);
    q.blur();
  });

  ui.setView = (v) => {
    show($('lobby'), v === 'lobby');
    show($('hud'), v === 'play');
    document.body.dataset.view = v;
    // During play the debug panel sits in the bottom stack, so it never covers the numbers.
    const dbg = $('debug');
    if (v === 'play') $('bottom').prepend(dbg); else document.body.appendChild(dbg);
  };

  ui.setLobby = (d) => {
    if (d.joinUrl !== lastJoin) {
      lastJoin = d.joinUrl;
      $('qr').innerHTML = d.joinUrl ? qrSvg(d.joinUrl) : '<div class="qr-none">No network</div>';
    }
    $('join-code').textContent = d.offline ? 'Offline' : d.code || '....';
    $('join-url').textContent = d.typedUrl || (d.offline ? 'The server link is not ready.' : 'Connecting.');
    $('seats').innerHTML = d.seats.map((s) => `
      <div class="seat card ${s.seated ? 'taken' : 'free'} ${s.selected ? 'selected' : ''}" style="--accent:${esc(s.color)}">
        <div class="seat-top"><span class="seat-no">Seat ${s.seat}</span>
          <span class="dot ${s.seated ? (s.connected ? 'on' : 'off') : ''}"></span>
          <span class="seat-state">${s.seated ? (s.connected ? 'Connected' : 'Reconnecting') : 'Empty'}</span></div>
        <div class="seat-name">${s.seated ? esc(s.name) : 'Waiting for a phone'}</div>
        <div class="seat-sensor">${esc(s.sensorText)}</div>
        <div class="seat-cal">${s.seated ? (s.calibrated ? 'Calibrated.' : 'Not calibrated. Speeds use the default scale.') : ''}</div>
        <div class="seat-btns">
          <button type="button" data-act="calibrate" data-seat="${s.seat}" ${s.seated ? '' : 'disabled'}>Calibrate</button>
          <button type="button" class="quiet" data-act="kick" data-seat="${s.seat}" ${s.seated ? '' : 'disabled'}>Free seat</button>
        </div>
      </div>`).join('');
    const course = (c) => `
      <button type="button" class="mode card setting-${esc(c.setting)}" data-act="mode" data-id="${esc(c.id)}" ${d.canCourse ? '' : 'disabled'}>
        <span class="mode-name">${esc(c.name)}</span>
        <span class="mode-sub">${c.par ? `9 holes. Par ${c.par}. ${Math.round(c.lengthM)} m.` : '9 holes.'}</span>
        <span class="mode-desc">${esc(c.description || '')}</span>
        <span class="mode-need">${d.canCourse ? 'Two player stroke play' : 'Needs two players'}</span>
      </button>`;
    $('modes').innerHTML = `
      <button type="button" class="mode card setting-range" data-act="mode" data-id="range" ${d.canRange ? '' : 'disabled'}>
        <span class="mode-name">Driving range</span>
        <span class="mode-sub">Every number for every shot.</span>
        <span class="mode-desc"></span>
        <span class="mode-need">${d.canRange ? 'One or two players' : 'Needs one player'}</span>
      </button>${d.courses.map(course).join('')}`;
    $('camera-text').textContent = d.camera.text;
  };

  ui.setCamera = ({ videoEl, text }) => {
    const box = $('camera-box');
    if (videoEl && videoEl.parentNode !== box) {
      box.textContent = '';
      videoEl.muted = true;
      videoEl.playsInline = true;
      box.appendChild(videoEl);
    }
    show(box, !!videoEl);
    $('camera-text').textContent = text;
  };

  ui.setCalibrate = (d) => {
    const el = $('calibrate');
    show(el, !!d);
    if (!d) return;
    const cells = [0, 1, 2].map((i) => `<div class="cal-swing ${d.swings[i] ? 'done' : ''}"><span>Swing ${i + 1}</span><b>${esc(d.swings[i] || '')}</b></div>`).join('');
    el.innerHTML = `<div class="panel card" style="--accent:${esc(d.color)}">
      <h2>Calibration for ${esc(d.name)}</h2>
      <p>Three normal full swings with the driver. Raw head speed is shown for each.</p>
      <div class="cal-swings">${cells}</div>
      <p class="cal-msg">${esc(d.message)}</p>
      <button type="button" class="quiet" data-act="cancel-cal">Cancel</button></div>`;
  };

  ui.setHole = (d) => {
    const el = $('hole-card');
    show(el, !!d);
    if (!d) return;
    el.innerHTML = `<div class="hole-title">${esc(d.title)}</div><div class="hole-sub">${esc(d.sub || '')}</div>
      <div class="hole-name">${esc([d.name, d.course].filter(Boolean).join('. '))}</div>`;
  };

  ui.setPlayers = (list) => {
    $('players').innerHTML = list.map((p) => `
      <div class="player card ${p.active ? 'active' : ''}" style="--accent:${esc(p.color)}">
        <div class="player-name"><span class="dot ${p.connected ? 'on' : 'off'}"></span>${esc(p.name)}</div>
        <div class="player-score"><b>${esc(p.main)}</b><span>${esc(p.sub)}</span></div>
        <div class="player-note">${esc(p.connected ? p.note : 'Phone is reconnecting')}</div>
      </div>`).join('');
  };

  ui.setTurn = (d) => {
    const el = $('turn');
    show(el, !!d);
    if (!d) return;
    const facts = [];
    if (d.distanceText) facts.push(`<div class="fact"><span>To the pin</span><b>${esc(d.distanceText)}</b></div>`);
    facts.push(`<div class="fact"><span>Club</span><b>${esc(d.clubName)}</b><i>${d.clubCarryM ? `about ${d.clubCarryM} m` : ''}</i></div>`);
    facts.push(`<div class="fact"><span>Lie</span><b>${esc(d.lie)}</b></div>`);
    if (d.elevationM != null) {
      const e = d.elevationM;
      const txt = d.isPutt
        ? (Math.abs(e) < 0.01 ? 'Level' : `${Math.round(Math.abs(e) * 100)} cm ${e > 0 ? 'uphill' : 'downhill'}`)
        : (Math.abs(e) < 0.5 ? 'Level' : `${Math.abs(e).toFixed(0)} m ${e > 0 ? 'uphill' : 'downhill'}`);
      facts.push(`<div class="fact"><span>Slope</span><b>${txt}</b></div>`);
    }
    el.style.setProperty('--accent', d.color);
    el.innerHTML = `<div class="turn-who"><b>${esc(d.name)}</b><span>${esc(d.strokeText || '')}</span><span>${esc(d.aimText || '')}</span></div>${facts.join('')}`;
  };

  ui.setWind = (w) => {
    show($('wind'), !!w);
    if (!w) return;
    $('wind-needle').setAttribute('transform', `rotate(${w.relDeg.toFixed(0)})`);
    $('wind-needle').style.opacity = w.speed < 0.5 ? 0.25 : 1;
    $('wind-speed').textContent = `${w.speed.toFixed(1)} m/s`;
    $('wind-word').textContent = w.word;
  };

  ui.setPrompt = (text, kind = 'soft') => {
    const el = $('prompt');
    show(el, !!text);
    el.className = text ? `kind-${kind}` : 'hidden';
    el.textContent = text || '';
  };

  ui.setBanner = (text, kind = null) => {
    const el = $('banner');
    el.className = text ? `kind-${kind || 'info'}` : 'hidden';
    el.textContent = text || '';
  };

  ui.setFlight = (d) => {
    const el = $('flight');
    show(el, !!d);
    if (!d) return;
    el.textContent = d.isPutt ? `${d.distM.toFixed(1)} m` : `${d.distM.toFixed(0)} m   Height ${Math.max(0, d.heightM).toFixed(0)} m`;
  };

  function renderShot() {
    const n = shotNumbers;
    const full = !!n && (!shotCompact || shotDetail);
    show($('shot-compact'), !!n && shotCompact);
    show($('shot-full'), full);
    if (!n) { $('inset-body').innerHTML = ''; return; }
    // With the full panel open the same numbers are in it, so the row shrinks to its hint.
    $('shot-compact').innerHTML = `${full ? '' : n.compact.map((r) => `<div class="fact"><span>${esc(r.label)}</span><b>${esc(r.value)}</b></div>`).join('')}
      <div class="tab-hint">Tab shows ${shotDetail ? 'less' : 'more'}</div>`;
    // On a course the panel shares the column with two score cards, so the ball rows go in two columns.
    const flags = n.flags.map((f) => `<div class="flag">${esc(f)}</div>`).join('');
    const body = n.body ? `<h3>Body${n.bodyNote ? ` <em>${esc(n.bodyNote)}</em>` : ''}</h3><div class="nums-2">${rows(n.body)}</div>` : '';
    $('shot-full').innerHTML = `<h3>Swing <em>${esc(n.clubName)}</em></h3>${rows(n.swing)}${flags}<h3>Ball</h3>${shotCompact ? `<div class="nums-2">${rows(n.ball)}</div>` : rows(n.ball)}${body}`;
    $('inset-body').innerHTML = n.body
      ? `${rows(n.body.slice(0, 3))}${n.bodyNote ? `<div class="flag">${esc(n.bodyNote)}</div>` : ''}` : '';
  }

  ui.showShot = (numbers, { compact = true } = {}) => {
    shotNumbers = numbers;
    shotCompact = compact;
    if (!numbers) shotDetail = false;
    renderShot();
  };

  ui.toggleShotDetail = () => { if (shotNumbers && shotCompact) { shotDetail = !shotDetail; renderShot(); } };

  ui.setInset = (on, d = null) => {
    const el = $('inset');
    show(el, !!on);
    if (!on || !d) return;
    el.classList.toggle('large', !!d.large);
    el.style.setProperty('--accent', d.color);
    $('inset-label').textContent = `${d.name}. Swing replay.`;
  };

  // Rectangle of the replay inset in css pixels, or null when hidden.
  ui.insetRect = () => {
    const el = $('inset');
    if (el.classList.contains('hidden') || $('hud').classList.contains('hidden')) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };

  ui.setRangeHistory = (list) => {
    const el = $('history');
    show(el, !!list);
    if (!list) return;
    const head = '<tr><th>No.</th><th>Player</th><th>Club</th><th>Head m/s</th><th>Ball m/s</th><th>Launch</th><th>Spin</th><th>Face to path</th><th>Carry m</th><th>Total m</th><th>Offline</th></tr>';
    const body = list.map((r) => `<tr style="--accent:${esc(r.color)}"><td>${r.n}</td><td class="who">${esc(r.name)}</td><td>${esc(r.club)}</td>
      <td>${esc(r.head)}</td><td>${esc(r.ball)}</td><td>${esc(r.launch)}°</td><td>${esc(r.spin)}</td><td>${esc(r.f2p)}</td>
      <td><b>${esc(r.carry)}</b></td><td>${esc(r.total)}</td><td>${esc(r.offline)}</td></tr>`).join('');
    el.innerHTML = `<h3>Shot history</h3><table>${head}${body || '<tr><td colspan="11" class="empty">No shots yet.</td></tr>'}</table>`;
  };

  ui.showScorecard = (d) => {
    const el = $('scorecard');
    show(el, !!d);
    if (!d) return;
    const holes = d.holeNumbers.map((n) => `<th>${n}</th>`).join('');
    const pars = d.pars.map((p) => `<td>${p}</td>`).join('');
    const parTotal = d.pars.reduce((a, b) => a + b, 0);
    const cls = (s, par) => (s == null ? '' : s < par ? 'under' : s > par ? 'over' : 'even');
    const players = d.players.map((p) => `<tr class="${d.leader === p.seat ? 'lead' : ''}" style="--accent:${esc(p.color)}">
      <th class="who">${esc(p.name)}</th>${d.pars.map((par, i) => `<td class="${cls(p.holes[i], par)}">${p.holes[i] ?? ''}</td>`).join('')}
      <td class="tot">${p.total}</td><td class="tot">${esc(p.toParText)}</td></tr>`).join('');
    el.innerHTML = `<div class="panel card">
      <h2>${esc(d.title)}</h2>
      ${d.result ? `<div class="result">${esc(d.result)}</div>` : ''}
      <div class="course-name">${esc(d.courseName || '')}</div>
      <table><tr><th class="who">Hole</th>${holes}<th>Total</th><th>To par</th></tr>
      <tr class="par"><th class="who">Par</th>${pars}<td class="tot">${parTotal}</td><td></td></tr>${players}</table>
      <p class="hint">${esc(d.hint)}</p></div>`;
  };

  ui.setDebug = (d) => {
    const el = $('debug');
    show(el, !!d);
    show($('keys'), !!d);
    if (!d) return;
    el.innerHTML = `<div>Debug seat ${d.seat}. Club ${esc(d.clubId)}. ${esc(d.phase)}.</div>
      <div>Face ${d.faceDeg}°. Path ${d.pathDeg}°. Keys [ ] and ; '</div>
      <div class="power"><i style="width:${Math.round((d.power / 1.1) * 100)}%"></i><span>${Math.round(d.power * 100)} percent</span></div>
      <div>${esc(d.note || 'Enter: Ready. Hold Space: swing. F: fixture. R: save swing.')}</div>`;
  };

  ui.setConnection = (connected, replaced = false) => {
    $('conn').textContent = replaced ? 'Another tab is the host now. Close it, then reload this page.' : 'Reconnecting to the server.';
    show($('conn'), !connected);
  };

  ui.toast = (text) => {
    const el = $('toast');
    el.textContent = text;
    show(el, true);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => show(el, false), 4000);
  };

  ui.fatal = (text) => { const el = $('fatal'); el.textContent = text; show(el, true); };

  return ui;
}
