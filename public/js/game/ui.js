// Owner: game-ui. All DOM of the host page: lobby, HUD, shot panel, scorecard, debug panel.
// The game calls these methods and never touches the DOM itself. The markup is in index.html.
// The look is described in docs/design/REPORT.md: painted boards, paper sheets, tee marker colours.

import qrcode from '/vendor/qrcode/qrcode.mjs';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const show = (el, on) => el.classList.toggle('hidden', !on);
// Writes only when the markup changed. A click is lost if its button is replaced between press and release.
const setHtml = (el, html) => { if (el.__html !== html) { el.__html = html; el.innerHTML = html; } };

// "187 m" becomes a large figure and a small unit.
function figure(value) {
  const m = /^([+-]?\d[\d.,]*)(.*)$/.exec(String(value ?? ''));
  return m ? `<b>${esc(m[1])}</b><i>${esc(m[2])}</i>` : `<b>${esc(value)}</b>`;
}
const rows = (list) => list.map((r) => `<div class="num"><span>${esc(r.label)}</span><span class="v">${figure(r.value)}</span></div>`).join('');
const fig = (r, cls = '') => `<div class="fig ${cls}"><span>${esc(r.label)}</span><div class="v">${figure(r.value)}</div></div>`;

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
  let lastCam = null;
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
    // A four character code is set in boxes, one per character, like the cells of a card.
    const code = d.offline ? 'Offline' : d.code || '....';
    const boxed = !d.offline && code.length === 4;
    $('join-code').classList.toggle('boxed', boxed);
    setHtml($('join-code'), boxed ? [...code].map((c) => `<span>${esc(c)}</span>`).join('') : esc(code));
    $('join-url').textContent = d.typedUrl || (d.offline ? 'The server link is not ready.' : 'Connecting.');
    setHtml($('seats'), d.seats.map((s) => `
      <div class="seat ${s.seated ? 'taken' : 'free'} ${s.selected ? 'selected' : ''}" style="--accent:${esc(s.color)}">
        <div class="seat-mark"><span>Seat</span><b>${s.seat}</b></div>
        <div class="seat-id">
          <div class="seat-name">${s.seated ? esc(s.name) : 'Waiting for a phone'}</div>
          <div class="seat-top"><span class="dot ${s.seated ? (s.connected ? 'on' : 'off') : ''}"></span>
            <span class="seat-state">${s.seated ? (s.connected ? 'Connected' : 'Reconnecting') : 'Empty'}</span></div>
        </div>
        <div class="seat-info">
          <div class="seat-sensor">${esc(s.sensorText)}</div>
          <div class="seat-cal">${s.seated ? (s.calibrated ? 'Calibrated.' : 'Not calibrated. Speeds use the default scale.') : ''}</div>
        </div>
        <div class="seat-btns">
          <button type="button" data-act="calibrate" data-seat="${s.seat}" ${s.seated ? '' : 'disabled'}>Calibrate</button>
          <button type="button" class="quiet" data-act="kick" data-seat="${s.seat}" ${s.seated ? '' : 'disabled'}>Free seat</button>
        </div>
      </div>`).join(''));
    const cell = (v) => `<span class="mode-n">${v == null ? '' : esc(v)}</span>`;
    const course = (c) => `
      <button type="button" class="mode setting-${esc(c.setting)}" data-act="mode" data-id="${esc(c.id)}" ${d.canCourse ? '' : 'disabled'}>
        <i class="mode-mark"></i>
<span class="mode-name">${esc(c.name)}</span><span class="mode-desc">${esc(c.description || '')}</span>
        ${cell(9)}${cell(c.par || null)}${cell(c.par ? Math.round(c.lengthM) : null)}
        <span class="mode-need">${d.canCourse ? 'Two player stroke play' : 'Needs two players'}</span>
      </button>`;
    setHtml($('modes'), `
      <div class="mode-head"><span></span><span>Course</span><span>Holes</span><span>Par</span><span>Metres</span><span></span></div>
      <button type="button" class="mode setting-range" data-act="mode" data-id="range" ${d.canRange ? '' : 'disabled'}>
        <i class="mode-mark"></i>
<span class="mode-name">Driving range</span><span class="mode-desc">Every number for every shot.</span>
        ${cell(null)}${cell(null)}${cell(null)}
        <span class="mode-need">${d.canRange ? 'One or two players' : 'Needs one player'}</span>
      </button>${d.courses.map(course).join('')}`);
    $('camera-text').textContent = d.camera.text;
    // A spare phone can be the body camera. Its join code is shown only when the game offers one.
    const camUrl = d.camUrl || '';
    if (camUrl !== lastCam) {
      lastCam = camUrl;
      $('cam-qr').innerHTML = camUrl ? qrSvg(camUrl) : '';
    }
    $('cam-line').textContent = camUrl ? d.camLine || '' : '';
    show($('cam-join'), !!camUrl);
  };

  // videoEl is a <video>, or a <canvas> when the picture comes from a camera phone.
  ui.setCamera = ({ videoEl, text }) => {
    const box = $('camera-box');
    if (videoEl && videoEl.parentNode !== box) {
      box.textContent = '';
      if ('muted' in videoEl) videoEl.muted = true;
      if ('playsInline' in videoEl) videoEl.playsInline = true;
      box.appendChild(videoEl);
    }
    show(box, !!videoEl);
    $('camera-text').textContent = text;
  };

  ui.setCalibrate = (d) => {
    const el = $('calibrate');
    show(el, !!d);
    if (!d) return;
    const cells = [0, 1, 2].map((i) => `<div class="cal-swing ${d.swings[i] ? 'done' : ''}"><span>Swing ${i + 1}</span><div class="v">${d.swings[i] ? figure(d.swings[i]) : ''}</div></div>`).join('');
    setHtml(el, `<div class="panel sheet" style="--accent:${esc(d.color)}">
      <h2><i class="mark"></i>Calibration for ${esc(d.name)}</h2>
      <p>Three normal full swings with the driver. Raw head speed is shown for each.</p>
      <div class="cal-swings">${cells}</div>
      <p class="cal-msg">${esc(d.message)}</p>
      <button type="button" class="quiet" data-act="cancel-cal">Cancel</button></div>`);
  };

  ui.setHole = (d) => {
    const el = $('hole-card');
    show(el, !!d);
    if (!d) return;
    // "Hole 7" is set like a tee sign: a small word over a large number.
    const m = /^Hole (\d+)$/.exec(d.title || '');
    const name = [d.name, d.course].filter(Boolean).join('. ');
    setHtml(el, `${m ? `<div class="hole-no"><span>Hole</span><b>${m[1]}</b></div>` : ''}
      <div class="hole-text">${m ? '' : `<div class="hole-title">${esc(d.title)}</div>`}
        <div class="hole-sub">${esc(d.sub || '')}</div>
        ${name ? `<div class="hole-name">${esc(name)}</div>` : ''}</div>`);
  };

  ui.setPlayers = (list) => {
    setHtml($('players'), list.map((p) => `
      <div class="player ${p.active ? 'active' : ''}" style="--accent:${esc(p.color)}">
        <i class="mark"></i>
        <div class="player-id">
          <div class="player-name">${esc(p.name)}</div>
          <div class="player-note"><span class="dot ${p.connected ? 'on' : 'off'}"></span>${esc(p.connected ? p.note : 'Phone is reconnecting')}</div>
        </div>
        ${p.main !== '' && p.main != null ? `<div class="player-score"><b>${esc(p.main)}</b><span>${esc(p.sub)}</span></div>` : ''}
      </div>`).join(''));
  };

  ui.setTurn = (d) => {
    const el = $('turn');
    show(el, !!d);
    if (!d) return;
    const facts = [];
    if (d.distanceText) facts.push(`<div class="fact lead"><span>To the pin</span><div class="v">${figure(d.distanceText)}</div></div>`);
    facts.push(`<div class="fact"><span>Club</span><div class="v"><b>${esc(d.clubName)}</b></div><em>${d.clubCarryM ? `about ${d.clubCarryM} m` : ''}</em></div>`);
    facts.push(`<div class="fact"><span>Lie</span><div class="v"><b>${esc(d.lie)}</b></div></div>`);
    if (d.elevationM != null) {
      const e = d.elevationM;
      const txt = d.isPutt
        ? (Math.abs(e) < 0.01 ? 'Level' : `${Math.round(Math.abs(e) * 100)} cm ${e > 0 ? 'uphill' : 'downhill'}`)
        : (Math.abs(e) < 0.5 ? 'Level' : `${Math.abs(e).toFixed(0)} m ${e > 0 ? 'uphill' : 'downhill'}`);
      facts.push(`<div class="fact"><span>Slope</span><div class="v">${figure(txt)}</div></div>`);
    }
    el.style.setProperty('--accent', d.color);
    setHtml(el, `<div class="turn-who"><b><i class="mark"></i><span>${esc(d.name)}</span></b><span>${esc(d.strokeText || '')}</span><span>${esc(d.aimText || '')}</span></div>${facts.join('')}`);
  };

  ui.setWind = (w) => {
    show($('wind'), !!w);
    if (!w) return;
    $('wind-needle').setAttribute('transform', `rotate(${w.relDeg.toFixed(0)})`);
    $('wind-needle').style.opacity = w.speed < 0.5 ? 0.25 : 1;
    setHtml($('wind-speed'), figure(`${w.speed.toFixed(1)} m/s`));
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
    setHtml(el, d.isPutt
      ? `<div class="fig"><span>Rolling</span><div class="v">${figure(`${d.distM.toFixed(1)} m`)}</div></div>`
      : `<div class="fig"><span>Distance</span><div class="v">${figure(`${d.distM.toFixed(0)} m`)}</div></div>
         <div class="fig"><span>Height</span><div class="v">${figure(`${Math.max(0, d.heightM).toFixed(0)} m`)}</div></div>`);
  };

  function renderShot() {
    const n = shotNumbers;
    const full = !!n && (!shotCompact || shotDetail);
    show($('shot-compact'), !!n && shotCompact);
    show($('shot-full'), full);
    if (!n) { setHtml($('inset-body'), ''); return; }
    // The five headline numbers lead, the first one largest. They are what is read from across the room.
    const heads = n.compact.map((r, i) => fig(r, i === 0 ? 'lead' : '')).join('');
    // With the full panel open the same numbers are in it, so the row shrinks to its hint.
    setHtml($('shot-compact'), `${full ? '' : heads}<div class="tab-hint">Tab shows ${shotDetail ? 'less' : 'more'}</div>`);
    // The headline numbers are not repeated in the detail rows below them.
    const lead = new Set(n.compact.map((r) => r.label));
    const rest = (list) => list.filter((r) => !lead.has(r.label));
    const flags = n.flags.map((f) => `<div class="flag">${esc(f)}</div>`).join('');
    const body = n.body ? `<h3>Body${n.bodyNote ? ` <em>${esc(n.bodyNote)}</em>` : ''}</h3><div class="nums-2">${rows(n.body)}</div>` : '';
    setHtml($('shot-full'), `<div class="shot-club"><span>Last shot</span><b>${esc(n.clubName)}</b></div>
      ${heads ? `<div class="figs">${heads}</div>` : ''}${flags}
      <h3>Swing</h3><div class="nums-2">${rows(heads ? rest(n.swing) : n.swing)}</div>
      <h3>Ball</h3><div class="nums-2">${rows(heads ? rest(n.ball) : n.ball)}</div>${body}`);
    setHtml($('inset-body'), n.body
      ? `${rows(n.body.slice(0, 3))}${n.bodyNote ? `<div class="flag">${esc(n.bodyNote)}</div>` : ''}` : '');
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
    const head = '<tr><th>No.</th><th class="who">Player</th><th class="who">Club</th><th>Head<br>m/s</th><th>Ball<br>m/s</th><th>Launch</th><th>Spin<br>rpm</th><th>Face<br>to path</th><th class="key">Carry<br>m</th><th>Total<br>m</th><th>Offline</th></tr>';
    const body = list.map((r) => `<tr style="--accent:${esc(r.color)}"><td>${r.n}</td><td class="who"><i class="mark"></i>${esc(r.name)}</td><td class="club">${esc(r.club)}</td>
      <td>${esc(r.head)}</td><td>${esc(r.ball)}</td><td>${esc(r.launch)}°</td><td>${esc(r.spin)}</td><td>${esc(r.f2p)}</td>
      <td class="key">${esc(r.carry)}</td><td>${esc(r.total)}</td><td>${esc(r.offline)}</td></tr>`).join('');
    setHtml(el, `<h3>Shot history</h3><table>${head}${body || '<tr><td colspan="11" class="empty">No shots yet.</td></tr>'}</table>`);
  };

  // Printed card conventions: a circle is under par, a square is over par, doubled for two or more.
  const mark = (s, par) => {
    if (s == null) return '';
    const diff = s - par;
    return diff <= -2 ? 'under eagle' : diff === -1 ? 'under birdie' : diff === 0 ? 'even' : diff === 1 ? 'over bogey' : 'over double';
  };

  ui.showScorecard = (d) => {
    const el = $('scorecard');
    show(el, !!d);
    if (!d) return;
    const holes = d.holeNumbers.map((n) => `<th>${n}</th>`).join('');
    const pars = d.pars.map((p) => `<td>${p}</td>`).join('');
    const parTotal = d.pars.reduce((a, b) => a + b, 0);
    const players = d.players.map((p) => `<tr class="who-row ${d.leader === p.seat ? 'lead' : ''}" style="--accent:${esc(p.color)}">
      <th class="who"><i class="mark"></i>${esc(p.name)}</th>${d.pars.map((par, i) => `<td class="${mark(p.holes[i], par)}"><span>${p.holes[i] ?? ''}</span></td>`).join('')}
      <td class="tot">${p.total}</td><td class="tot par-diff ${p.toPar < 0 ? 'under' : ''}">${esc(p.toParText)}</td></tr>`).join('');
    setHtml(el, `<div class="panel sheet card-sheet ${d.final ? 'final' : ''}">
      <div class="card-head">
        <div><div class="course-name">${esc(d.courseName || '')}</div><h2>${esc(d.title)}</h2></div>
        ${d.result ? `<div class="result">${esc(d.result)}</div>` : ''}
      </div>
      <table><tr class="head"><th class="who">Hole</th>${holes}<th class="tot">Total</th><th class="tot">To par</th></tr>
      <tr class="par"><th class="who">Par</th>${pars}<td class="tot">${parTotal}</td><td class="tot"></td></tr>${players}</table>
      <div class="card-foot">
        <p class="card-key"><i class="key-under"></i>Under par<i class="key-over"></i>Over par</p>
        <p class="hint">${esc(d.hint)}</p>
      </div></div>`);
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
