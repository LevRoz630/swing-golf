# Swing Golf: build spec

Two players, one room. The laptop is the screen. Each player swings their own phone like a club. The phone's motion sensors decide the shot. The laptop webcam records the body and drives a third-person figure.

This file is the only contract between six builders who do not talk to each other. Follow names, fields, units and signs exactly. If something is wrong or missing, append a dated note to `SPEC-NOTES.md`, make the smallest sensible choice, and continue. Do not edit `SPEC.md`.

## 0. Ground rules

- Port **8443**. Host page: `https://localhost:8443/`. Phone page: `https://<lan-ip>:8443/phone.html?c=<CODE>`.
- No build step. Plain ES modules. Server dependency: `ws` only. Node 22.
- Browser modules import three.js through an import map (section 2). Vendored files are in `public/vendor`. No network requests to the internet at run time.
- Units: metres, seconds, m/s, radians per second for sensor rates, degrees for every angle in a contract object, rpm for spin. Times in contracts are milliseconds unless the field name ends in `S`.
- On-screen text: plain short sentences. No em dashes. Distances shown in metres, speeds in m/s.
- **Pure modules** must run in Node with no DOM and must not import `three`: everything in `shared/`, `swing/`, `physics/`, `course/`, plus `body/metrics.js`, `body/synthetic.js`, `game/rules.js`. Relative imports only (for example `../shared/geom.js`).
- All randomness comes from `shared/rng.js` with an explicit seed. Same inputs give the same shot.
- Write only files you own. You may add private helper files inside a folder you own. Nobody imports another owner's private files, only the exports listed here.
- Tests: `tests/<owner>.test.mjs` using `node:test` and `node:assert`. `npm test` runs `node --test "tests/*.test.mjs"`. Do not launch a browser. Stop any server you start. Tests that start the server must use `startServer({ port: 0 })` and temp dirs.
- Memory budget on the host page: under 600 MB total. One hole loaded at a time. No image downloads; textures are procedural canvases of at most 1024 px.
- The stubs in the tree throw `not implemented`. Replace the body, keep the export names and signatures.

## 1. File tree and owners

Owners: `server-phone`, `swing-analysis`, `ball-physics`, `courses-render`, `body-capture`, `game-ui`. Files marked `architect` are finished and frozen: read them, do not edit them.

```
swing-golf/
  package.json                      architect
  play.sh                           architect   starts the server, opens the host page
  SPEC.md                           architect
  SPEC-NOTES.md                     shared, append only
  server/
    server.js                       server-phone   HTTPS static files, WebSocket, fallback transport, startServer()
    cert.js                         server-phone   self-signed certificate with openssl
    sessions.js                     server-phone   sessions, seats, identity. Pure logic, no sockets
  tools/
    fake-phone.mjs                  server-phone   Node client that joins as a phone and plays a fixture
  public/
    index.html                      game-ui        host page
    phone.html                      server-phone   phone page
    css/host.css                    game-ui
    css/phone.css                   server-phone
    vendor/                         architect      three, mediapipe, models, qrcode (section 2)
    js/shared/constants.js          architect      PORT, physics constants, SURFACE ids, storage keys
    js/shared/clubs.js              architect      CLUBS, getClub, stepClub, suggestClub
    js/shared/protocol.js           architect      MSG, BUTTON, SCREEN, HAPTIC, ERROR, CLOSE, TIMING, S
    js/shared/geom.js               architect      bearings, wind vector, polygons
    js/shared/rng.js                architect      createRng, hashSeed
    js/shared/contracts.js          architect      makeSwingResult, invalidSwingResult, DEFAULT_CALIBRATION, QUALITY_FLAGS
    js/phone/phone-main.js          server-phone   phone UI, identity, reconnect, wake lock
    js/phone/sensors.js             server-phone   devicemotion capture and normalising
    js/net/host-link.js             server-phone   host side connection, used by game-ui
    js/swing/analyze.js             swing-analysis analyzeSwing
    js/swing/detector.js            swing-analysis createSwingDetector (streaming)
    js/swing/calibration.js         swing-analysis computeCalibration
    js/swing/synth.js               swing-analysis generateSwing (synthetic samples)
    js/physics/launch.js            ball-physics   computeLaunch
    js/physics/flight.js            ball-physics   simulateShot
    js/course/index.js              courses-render listCourses, getCourse, getRange
    js/course/terrain.js            courses-render createTerrain
    js/course/courses/links.js      courses-render seaside links, 9 holes
    js/course/courses/parkland.js   courses-render wooded parkland, 9 holes
    js/course/courses/canyon.js     courses-render desert canyon, 9 holes
    js/course/courses/range.js      courses-render driving range
    js/render/world.js              courses-render createWorld (three.js scene)
    js/body/capture.js              body-capture   createBodyCapture (camera, pose landmarker, buffer)
    js/body/synthetic.js            body-capture   syntheticSwingFrames (canned pose swing)
    js/body/metrics.js              body-capture   computeBodyMetrics
    js/body/figure.js               body-capture   createFigure (3D figure and replay)
    js/game/main.js                 game-ui        boot
    js/game/rules.js                game-ui        turn order, scoring, penalties. Pure
    js/game/debug-input.js          game-ui        keyboard debug swing and fixture player
    js/game/*.js                    game-ui        lobby, hud, cameras, range mode, round, scorecard, audio
  fixtures/swings/*.json            swing-analysis synthetic and recorded swings
  fixtures/swings/index.json        swing-analysis list of fixture file names
  tests/server.test.mjs             server-phone
  tests/swing.test.mjs              swing-analysis
  tests/physics.test.mjs            ball-physics
  tests/course.test.mjs             courses-render
  tests/body.test.mjs               body-capture
  tests/game.test.mjs               game-ui
  certs/  data/                     created by the server at run time
```

## 2. Vendored libraries

| What | Path under `public/vendor` | How to import |
|---|---|---|
| three r187 | `three/build/three.module.js` (needs `three.core.js` beside it) | `import * as THREE from 'three'` |
| OrbitControls | `three/addons/controls/OrbitControls.js` | `import { OrbitControls } from 'three/addons/controls/OrbitControls.js'` |
| BufferGeometryUtils | `three/addons/utils/BufferGeometryUtils.js` | same pattern |
| Sky | `three/addons/objects/Sky.js` | same pattern |
| MediaPipe Tasks Vision 1.4.0 | `mediapipe/vision_bundle.mjs`, `mediapipe/wasm/` | `import { FilesetResolver, PoseLandmarker } from '/vendor/mediapipe/vision_bundle.mjs'` then `FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm')` |
| Pose model | `models/pose_landmarker_lite.task` | `baseOptions.modelAssetPath: '/vendor/models/pose_landmarker_lite.task'` |
| QR code | `qrcode/qrcode.mjs` | `import qrcode from '/vendor/qrcode/qrcode.mjs'`; `const q = qrcode(0, 'M'); q.addData(url); q.make(); q.getModuleCount(); q.isDark(row, col)` or `q.createSvgTag({ cellSize: 6, margin: 4 })` |

`public/index.html` must contain this before any module script:

```html
<script type="importmap">
{ "imports": { "three": "/vendor/three/build/three.module.js", "three/addons/": "/vendor/three/addons/" } }
</script>
```

Only modules that render (`render/world.js`, `body/figure.js`, `game/*`) import `three`. There must be one copy of three in the page.

## 3. Coordinates

- World: right handed, **+Y up**, **north = −Z**, **east = +X**. Metres. This matches the three.js default camera, which looks down −Z.
- 2D ground points are `[x, z]`. 3D points are `[x, y, z]`. Polygons are arrays of `[x, z]`, not closed.
- **Bearing**: degrees clockwise from north seen from above. `0` = −Z, `90` = +X. `dir = [sin b, −cos b]`. Use `shared/geom.js`.
- **Wind**: `{ speed, dirDeg }`. `speed` in m/s. `dirDeg` is the bearing the air moves **toward**. A wind with `dirDeg` equal to the aim bearing is a tailwind. Use `windVector(wind)`.
- **Aim**: `aimDeg` is the bearing of the target line. Every "left/right" number in swing and shot contracts is relative to the target line: **positive = right of the target line seen from behind the ball**, for right and left handed players alike.
- Each hole has its own local frame and is loaded alone. The tee is near `[0, 0]` and play runs roughly toward −Z.
- Ball position is the point where the ball touches the ground. At rest `pos[1] === terrain.heightAt(x, z)`. The renderer adds the ball radius.
- **Host time** is `performance.now()` on the host page, in ms. **Phone time** is the phone's own `performance` clock. `link.toHostTime(seat, tPhone)` converts.

## 4. Network

### 4.1 Server (`server/server.js`)

```js
export async function startServer({ port = Number(process.env.PORT) || 8443, publicDir, fixturesDir, certDir, dataDir, log = console.log } = {})
// → { port, urls: string[], close(): Promise<void> }
```

Running `node server/server.js` calls `startServer()` and prints the host URL and the phone URLs. It must not open a browser.

- HTTPS on `0.0.0.0:<port>`. `server/cert.js` exports `ensureCert({ certDir, hosts }) → { key, cert }`. It runs `openssl` once to write `certs/key.pem` and `certs/cert.pem` (10 years, SAN = `localhost`, `127.0.0.1` and every LAN IPv4). It reuses the files on later runs so the phone's accepted exception keeps working. It regenerates only when a current LAN IP is missing from the SAN list.
- Static files: `/` → `public/index.html`; `/phone.html`; `/js/**`; `/css/**`; `/vendor/**`; `/fixtures/**` → the `fixtures` folder. `/j/<CODE>` redirects to `/phone.html?c=<CODE>`. MIME types must include `.js` and `.mjs` as `text/javascript`, `.wasm` as `application/wasm`, `.task` as `application/octet-stream`, `.json`. Send `Cache-Control: no-cache` for everything except `/vendor/**`. Reject paths that leave the served folders.
- `GET /api/info` → `{ ok: true, v: 1, port, urls: [phone base urls], code: <newest session code or null> }`.
- WebSocket at `/ws`. JSON text frames, each with a `type` from `MSG` in `shared/protocol.js`. Unknown types get `error` with `bad_message` and are otherwise ignored.
- Sessions and seats are saved to `data/sessions.json` on every change (debounced 200 ms) and loaded on start, so a server restart keeps seats. Sessions older than `TIMING.SESSION_TTL_MS` are dropped.

### 4.2 Identity and seats (the part that failed before)

- The phone creates `playerId` once (`crypto.randomUUID()`) and keeps it in `localStorage[STORAGE.PLAYER_ID]`. It also stores name, calibration and the last session code.
- A session has a 4 character code from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` and exactly two seats, `1` and `2`.
- `hello` with a `playerId` that already holds a seat in that session **always resumes that seat**, whatever happened in between. The old socket for that player, if any, is closed with `CLOSE.REPLACED`. A reconnect is never a new player.
- `hello` with a new `playerId` takes the lowest free seat. If both seats are held, the server answers `error` `session_full` with the seat list.
- **A disconnect never frees a seat.** Only the host frees a seat (`kick`) or starts a new session (`new_session`).
- Takeover: if a new `playerId` gets `session_full` and a seat is currently disconnected, the phone shows that seat's name with a "Take this seat" button and sends `claim`. The server rebinds the seat to the new `playerId` and keeps its name, calibration and cached state. This covers cleared browser storage and a changed laptop IP address (a new IP is a new origin with empty storage). A connected seat cannot be claimed (`seat_taken`).
- The server caches, per seat, the last `state` and `calibration` messages the host sent. On every resume it sends them again inside `welcome`, so the phone screen is right even before the host reacts.
- The host is identified the same way: `hostId` in `localStorage[STORAGE.HOST_ID]`, session code in `STORAGE.HOST_CODE`. A reloaded host page sends the code and gets the same session with the same seats. One host socket per session; a newer one replaces the older.
- Phone reconnect: on close or error retry after `RECONNECT_MIN_MS`, times 1.5 each try, capped at `RECONNECT_MAX_MS`, forever. Reconnect at once on `visibilitychange` to visible, `pageshow` and `online`. Each new socket starts with `hello`.
- Screen lock: on the first tap request `navigator.wakeLock.request('screen')`; request it again on every return to visible. Report the result in `sensor_status`.
- Heartbeat: phone and host send `ping` every `PING_MS`. The server answers `pong`. No message from a phone for `SEAT_OFFLINE_MS` marks the seat `connected: false` and tells the host. After `SOCKET_DEAD_MS` the server closes the socket with `CLOSE.TIMEOUT`. The phone treats 2 missed pongs as a dead socket and reconnects.

### 4.3 Messages

`Seat` object, used in several messages:

```js
{ seat: 1 | 2, playerId: string | null, name: string, connected: boolean,
  calibration: Calibration | null,
  sensor: { motion: 'granted'|'denied'|'unsupported'|'pending', hasGyro: boolean, rateHz: number, wakeLock: boolean } | null,
  local: boolean }   // true only for debug seats created in the host page
```

Phone → server:

| type | fields |
|---|---|
| `hello` | `v: 1, code, playerId, name, calibration: Calibration\|null, ua` |
| `claim` | `v: 1, code, playerId, name, seat` |
| `ping` | `t` (phone time) |
| `button` | `id` (a `BUTTON` value), `value` (number or null), `n` (counter, increases by 1 per press) |
| `sensor_status` | `motion, hasGyro, rateHz, wakeLock` |
| `samples` | `seq` (0 for the first batch after arming, then +1), `tSend` (phone time at send), `rateHz`, `s: Sample[]` |

Server → phone:

| type | fields |
|---|---|
| `welcome` | `seat, playerId, name, code, hostConnected, state: PhoneState\|null, calibration: Calibration\|null` |
| `error` | `code` (an `ERROR` value), `message`, `seats: [{ seat, name, connected }]` (for `session_full`) |
| `pong` | `t` (echo), `serverT` (server epoch ms) |
| `host_status` | `connected` |
| `kicked` | none. The phone forgets the last code and shows "Seat freed." |
| `state` | a `PhoneState` (from the host) |
| `haptic` | `kind` (a `HAPTIC` value), `pattern: number[]` (ms, for `navigator.vibrate`) |
| `calibration` | `calibration: Calibration`. The phone stores it in `localStorage`. |

Host → server:

| type | fields |
|---|---|
| `host_hello` | `v: 1, hostId, code: string\|null` (null or unknown code = create a session) |
| `to_phone` | `seat, msg` where `msg.type` is `state`, `haptic` or `calibration`. Relayed as is. `state` and `calibration` are cached. |
| `kick` | `seat` |
| `new_session` | none. All seats are freed and a new code is made. |
| `ping` | `t` |

Server → host:

| type | fields |
|---|---|
| `session` | `code, primaryUrl, urls: string[], seats: [Seat, Seat]`. `primaryUrl` is the full phone join URL with the code, on the LAN IP of the default route. Sent after `host_hello` and after `new_session`. |
| `seat` | `seat: Seat`. Sent on every change: join, resume, disconnect, name, sensor status, calibration. |
| `button` | `seat, playerId, id, value, n` |
| `samples` | `seat, playerId, seq, tSend, rateHz, s` |
| `pong`, `error` | as above |

`PhoneState` (the phone is a thin terminal; the host decides what it shows):

```js
{ type: 'state',
  rev: number,            // host increments on every send; the phone ignores a lower rev than it has
  screen: 'lobby'|'waiting'|'turn'|'armed'|'result'|'calibrate',   // SCREEN
  armed: boolean,         // true: the phone streams samples and ignores all touches
  title: string,          // one short line, large
  lines: string[],        // up to 4 short lines
  club: { id, name } | null,
  buttons: string[],      // BUTTON ids to show: 'ready', 'aim', 'club', 'ok'
  accent: string }        // css colour of this player
```

### 4.4 Phone page behaviour

- First visit: ask for a name, show the safety line **"Use a wrist strap or put the phone in a sock before you swing."** and a "Start" button. The tap on Start calls `DeviceMotionEvent.requestPermission()` when that function exists (iOS), then attaches the `devicemotion` listener, requests the wake lock, and sends `sensor_status`. The safety line is also shown on the `turn` screen.
- Grip text shown on `turn` and `calibrate`: **"Hold the phone between your palms with the top edge pointing at the ground. Hold still, then swing."**
- While `armed` is true: full screen dark panel with the title, no buttons, all touches ignored, samples streamed. There is no cancel on the phone; the host disarms after a swing, after `ARM_TIMEOUT_MS`, or when the host presses Esc.
- `aim` and `club` buttons are two-sided (left/right, longer/shorter) and send `value` −1 or +1. Holding repeats at 8 presses per second.
- `haptic`: call `navigator.vibrate(pattern)` when it exists. No error when it does not (iOS).
- When the socket is down show "Reconnecting." and keep the last screen. When `hostConnected` is false show "Waiting for the laptop."
- The phone never decides game state. It renders `PhoneState`, sends buttons and samples.

### 4.5 Fallback transport

Some iOS versions refuse `wss` to a self-signed certificate even after the page is accepted. Structure the server around a `Connection` object (`send(msg)`, `close(code)`, `onMessage`) so the transport is swappable, and add this after the WebSocket path works:

- `GET /api/phone/events?pid=<playerId>`: Server-Sent Events, one JSON message per `data:` line.
- `POST /api/phone/send?pid=<playerId>`: body is a JSON array of messages, handled in order.
- The phone switches to this when the WebSocket fails to open 3 times in a row while `GET /api/info` succeeds. Same messages, same identity rules.

### 4.6 Host link (`public/js/net/host-link.js`)

```js
export function createHostLink({ url } = {})   // url defaults to wss://<location.host>/ws
// → link:
link.connect()                    // → Promise<session message>. Sends host_hello with stored hostId and code. Reconnects forever with the same backoff as the phone.
link.on(event, cb)                // → unsubscribe function
//   'session' (msg)   'seat' (Seat)   'button' ({ seat, playerId, id, value, n })
//   'samples' ({ seat, playerId, seq, tSend, rateHz, s, gap: boolean })   gap = seq did not follow the previous seq
//   'status' ({ connected: boolean })
link.session                      // last session message or null
link.seats                        // [Seat, Seat], always length 2, includes local seats
link.sendState(seat, phoneState)  // adds type and rev
link.haptic(seat, kind)           // fills in a default pattern per kind
link.setCalibration(seat, calibration)   // to phone, and saved in localStorage[STORAGE.HOST_CALIBRATIONS][playerId]
link.kick(seat)
link.newSession()
link.toHostTime(seat, tPhone)     // → host ms. offset = minimum of (host receive time − tSend) over the last 5 s of batches
link.addLocalSeat(seat, name)     // debug: makes a seat with playerId 'debug-<seat>', local: true, connected: true. Emits 'seat'.
link.injectLocal(msg)             // debug: emit a server → host message ('button' or 'samples') as if it came from the network
```

Messages sent to a local seat are dropped silently. For a local seat `toHostTime` uses offset 0, so debug samples must carry host time stamps.

### 4.7 `tools/fake-phone.mjs`

`node tools/fake-phone.mjs --code K7QP --name Ann --id fixed-id-1 --fixture driver-straight [--drop-after-ms 3000]`. Connects over the real WebSocket with `rejectUnauthorized: false`, sends `hello`, presses `ready` when it gets a `turn` state, and streams the fixture at real time when armed. `--drop-after-ms` closes the socket and reconnects with the same id. Used by `tests/server.test.mjs` to prove a reconnect, a reload (new socket, same id) and a 20 s silence all return the same seat.

## 5. Swing data

### 5.1 Sample

One sample is an array (indices in `S` from `shared/protocol.js`):

```
[t, ax, ay, az, wx, wy, wz]
```

- `t`: phone time in ms, from `event.timeStamp` when it is on the `performance.now()` timeline, else `performance.now()` at the event. Never decreasing.
- `ax, ay, az`: `accelerationIncludingGravity` in m/s², device axes (x to the right of the screen, y to the top edge, z out of the screen). **Normalised so that a phone at rest, flat, screen up, reads `az ≈ +9.81`.** Android reports this already. iOS Safari reports the opposite sign, so `sensors.js` negates all three on iOS.
- `wx, wy, wz`: rotation rate in **rad/s** about device x, y, z. From `rotationRate`: `wx = beta`, `wy = gamma`, `wz = alpha`, each converted from degrees per second. (In the DeviceMotion spec alpha is about z, beta about x, gamma about y.)
- Null sensor values are sent as `0` and `hasGyro: false` is reported. Take every event the browser gives (usually 60 Hz). Round values to 4 decimals. Flush a batch every `SAMPLE_BATCH_MS` while armed.

### 5.2 Grip and club model

The player holds the phone between the palms like a club grip: **top edge pointing down at the ground** (the virtual shaft runs along device +y), screen facing either way along the target line. The club face normal is device ±z; the analysis resolves the sign from the direction of head travel at impact, so both screen directions work. Handedness is detected from the sign of rotation about the vertical during the downswing (seen from above a right hander's downswing turns anticlockwise), so there is no handedness setting.

The target line is set at address: the horizontal direction of the face normal while the phone is still. Path and face at impact are measured against it with gyro-integrated orientation.

Speed model (constants in `shared/constants.js`):

```
omegaImpact  = rotation rate at impact about axes perpendicular to the shaft, rad/s
full swing:  rawHeadSpeed = omegaImpact × REF_RADIUS_M
             headSpeed    = rawHeadSpeed × calibration.speedScale × club.refHeadSpeed / REF_DRIVER_SPEED
putter:      rawHeadSpeed = headSpeed = omegaImpact × PUTT_RADIUS_M      (no calibration scale)
```

Phone gyros often clip near 34.9 rad/s (2000 deg/s). When the rate clips around impact, extrapolate the peak from the samples on both sides, set `gyro_saturated` and lower `quality.score`.

### 5.3 SwingResult

Built by `analyzeSwing`. `shared/contracts.js` `makeSwingResult()` returns a complete example; use it in tests.

```js
{ valid: boolean,
  reason: null | 'too_slow' | 'no_address' | 'no_impact' | 'gap' | 'too_short' | 'not_a_swing',
  clubId: string, isPutt: boolean,
  handed: 'R' | 'L',
  headSpeed: number,          // m/s, calibrated, at the head of the selected club
  rawHeadSpeed: number,       // m/s, before calibration and club scaling
  omegaImpact: number,        // rad/s
  faceDeg: number,            // face direction at impact relative to the target line. + = points right
  pathDeg: number,            // direction the head travels at impact relative to the target line. + = to the right
  faceToPathDeg: number,      // faceDeg − pathDeg. + = face points right of the path (fade or slice spin for a right hander)
  attackDeg: number,          // vertical direction of head travel at impact. + = upward
  dynamicLoftDeltaDeg: number,// shaft lean at impact relative to address. + = more loft
  tempoRatio: number,         // backswingMs / downswingMs. About 3 for a full swing, about 2 for a putt
  backswingMs: number, downswingMs: number,
  addressT: number, startT: number, topT: number, impactT: number, endT: number,   // phone time, ms
  quality: { score: number /* 0..1 */, flags: string[] /* QUALITY_FLAGS */, sampleRateHz: number, saturatedMs: number },
  trace: null | { t: number[], omega: number[] } }   // about 60 points across the swing, for a HUD plot
```

Limits the analysis enforces: `faceDeg` and `pathDeg` clamped to ±20, `attackDeg` to ±10, `dynamicLoftDeltaDeg` to ±10. A full swing is valid from `omegaImpact ≥ 3` rad/s, a putt from `≥ 0.25` rad/s. Impact is the moment in the downswing when the shaft passes closest to its address direction; if that cannot be found, use the peak of `omega` and set `off_plane`.

### 5.4 Functions (`public/js/swing/`)

```js
// analyze.js
export function analyzeSwing(samples, { clubId, calibration = DEFAULT_CALIBRATION, addressT = null } = {})  // → SwingResult
// samples: Sample[] that include at least 300 ms of address before the swing starts.

// detector.js
export function createSwingDetector({ clubId = 'DR', calibration = DEFAULT_CALIBRATION } = {})
// → detector:
detector.push(samples, { gap = false } = {})   // → events[] (may be empty)
//   { type: 'address', t }                       phone still for 500 ms with the top edge pointing down
//   { type: 'address_lost', t }                  moved away without swinging
//   { type: 'swing', result: SwingResult, samples: Sample[] }   samples = address through follow-through
detector.setClub(clubId)
detector.setCalibration(calibration)
detector.reset()                // call on arming
detector.state                  // 'idle' | 'address' | 'swinging'
```

A swing is only reported after an address. A gap during a swing gives `valid: false, reason: 'gap'`. The detector calls `analyzeSwing` itself. Keep at most 8 s of samples.

```js
// calibration.js
export function computeCalibration(results /* SwingResult[], valid driver swings */)   // → Calibration
// speedScale = clamp(REF_DRIVER_SPEED / median(rawHeadSpeed), 0.5, 2.0); handed = majority; swings = count.

// synth.js
export function generateSwing({ clubId = 'DR', handed = 'R', rawHeadSpeed = 40, faceDeg = 0, pathDeg = 0, attackDeg = 0,
  tempoRatio = 3, backswingMs = 750, addressMs = 1000, followMs = 500, rateHz = 60, t0 = 0, noise = 0.02, seed = 1,
  gyroLimit = Infinity, accelLimit = Infinity, screenTowardTarget = true } = {})   // → Sample[]
```

`generateSwing` builds a rigid-body club swing and derives what the phone sensors would read, so `analyzeSwing(generateSwing(p))` returns about `p` (speed within 5 percent, angles within 1.5 degrees with default noise). This round trip is the main test.

### 5.5 Calibration

```js
Calibration = { v: 1, speedScale: number, handed: 'R'|'L'|null, swings: number, updatedAt: string|null }
```

Three valid full swings with the driver in the lobby set it. A normal swing by that player then gives a 40 m/s driver. Stored on the phone in `localStorage[STORAGE.CALIBRATION]` (the phone sends it in every `hello`), cached by the server in the seat, and mirrored by the host link in `localStorage[STORAGE.HOST_CALIBRATIONS]`. A seat with no calibration uses `DEFAULT_CALIBRATION`.

### 5.6 Fixtures (`fixtures/swings/<name>.json`)

```js
{ "format": "swing-fixture/1", "name": "driver-straight", "description": "…",
  "source": "synthetic" | "recorded",
  "clubId": "DR", "rateHz": 60,
  "params": { … generateSwing params … } | null,
  "samples": [[t, ax, ay, az, wx, wy, wz], …],     // t starts at 0
  "expect": { "valid": true, "handed": "R", "headSpeed": [38, 42], "faceToPathDeg": [-1.5, 1.5], "pathDeg": [-1.5, 1.5], "tempoRatio": [2.6, 3.4] } }
```

`expect` ranges are `[min, max]` on SwingResult fields with `DEFAULT_CALIBRATION`. Required fixtures: `driver-straight`, `driver-slice` (face 6 right of path), `driver-hook`, `driver-soft` (28 m/s), `iron7-straight`, `wedge-half` (15 m/s), `putt-3m`, `putt-10m`, `lefty-driver`, `driver-saturated` (gyroLimit 34.9), `screen-away` (screenTowardTarget false), `not-a-swing` (valid false). `index.json` is `{ "fixtures": ["driver-straight.json", …] }`. Recorded real swings saved from the host (debug key R) use the same format with `source: "recorded"` and `expect: {}`.

## 6. Ball physics (`public/js/physics/`)

Ball physics owns the step from swing to launch and the whole flight.

```js
// launch.js
export function computeLaunch(swing /* SwingResult */, club /* from getClub */, lie, { seed = 1 } = {})   // → LaunchConditions
// lie = { surface: SURFACE id, normal: [nx, ny, nz], aimDeg: number }

// flight.js
export function simulateShot(launch, start, env)   // → ShotResult
// start = { pos: [x, y, z], aimDeg: number }
// env   = { terrain: Terrain, wind: { speed, dirDeg }, pin: [x, z], stimp: number, firmness: number /* 0 soft .. 1 hard */, seed: number }
```

```js
LaunchConditions = {
  clubId: string, isPutt: boolean, lie: string,
  ballSpeed: number,       // m/s
  smash: number,           // ballSpeed / headSpeed
  launchDeg: number,       // vertical launch angle above the horizontal
  azimuthDeg: number,      // start direction relative to the target line. + = right
  spinRpm: number,         // total spin
  spinAxisDeg: number,     // tilt of the spin axis. 0 = pure back spin. + = ball curves right
  backSpinRpm: number,     // spinRpm × cos(axis)
  sideSpinRpm: number }    // spinRpm × sin(axis). + = curves right

ShotResult = {
  launch: LaunchConditions,
  start: { pos, aimDeg },
  points: [[t, x, y, z], …],    // t in seconds from impact, fixed step 1/60 s, first point at start.pos, last point at rest
  events: [{ type, t, pos: [x, y, z], surface }],   // type: 'land' | 'bounce' | 'roll' | 'tree' | 'rock' | 'water' | 'ob' | 'holed' | 'stop'
  carryM: number,          // ground distance from start to first landing
  totalM: number,          // ground distance from start to the final position
  apexM: number,           // highest point above start.pos[1]
  flightTimeS: number, totalTimeS: number,
  carryOfflineM: number,   // lateral offset of the landing point from the target line. + = right
  offlineM: number,        // same for the final position
  landingAngleDeg: number, // descent angle at first landing, positive
  bounces: number,
  outcome: 'in_play' | 'holed' | 'water' | 'ob',
  holed: boolean,
  final: { pos: [x, y, z], surface: string },      // where the ball stopped or entered water or went out
  penaltyStrokes: 0 | 1,
  next: { pos: [x, y, z], surface: string } | null }   // where the next stroke is played from. null when holed
```

Required behaviour:

- Launch: ball speed from head speed and a per-club smash factor; launch angle and spin from loft, `attackDeg` and `dynamicLoftDeltaDeg`; `azimuthDeg` mostly from `faceDeg` (about 80 percent face, 20 percent path); `spinAxisDeg` from `faceToPathDeg`. Lie effects: rough and bunker cut speed and spin and add seeded scatter, tee and fairway are clean. No hidden random error on clean lies: the measured swing decides the shot.
- A square reference swing (`makeSwingResult({ clubId })`) from a fairway lie (driver from the tee), calm, flat, firmness 0.5, must carry within 8 percent of `club.typicalCarryM` and total within 12 percent of `typicalTotalM`. Test this for every club.
- Flight: gravity, drag and Magnus lift with speed and spin dependent coefficients, spin decay, wind relative velocity. Integrate at 2 ms or finer with RK4 or similar. Output at 1/60 s.
- Ground: bounce with restitution and friction per surface and impact angle, back spin reduces forward bounce, `firmness` scales restitution; roll with rolling resistance per surface plus the slope from `terrain.normalAt`. Bunker: almost no bounce or roll. Water: stop, `outcome: 'water'`. Outside bounds or `ob` surface: `outcome: 'ob'`.
- Obstacles from `terrain.obstacles`: trunk and rock are solid (deflect and lose most speed), canopy slows the ball and scatters it with the seed.
- Putting (`launch.isPutt`): `ballSpeed = 1.7 × headSpeed`, launch 0, skid then roll on the green using `env.stimp` (rolling deceleration `≈ 1.83² / (2 × stimp × 0.3048)` m/s² on flat green) and the slope. Other surfaces slow a putt much more.
- Holing: the ball is holed when it passes within `HOLE_RADIUS` of `env.pin` on the ground at under 1.6 m/s (less when off centre), or when it lands in the hole from the air at low speed. It stops there, `outcome: 'holed'`.
- `next`: for `in_play` the final position. For `water` the last dry point of the path, moved 2 m back along the path, `penaltyStrokes: 1`. For `ob` the start position (replay), `penaltyStrokes: 1`.
- Always ends: cap at 60 s of simulated time. Typical call under 30 ms.

## 7. Courses and terrain (`public/js/course/`)

```js
// index.js
export function listCourses()        // → [{ id, name, setting, description, par, lengthM, holes: 9 }]
export function getCourse(id)        // → Course. ids: 'links', 'parkland', 'canyon'
export function getRange()           // → { course: Course-like with id 'range', hole: Hole }
// terrain.js
export function createTerrain(course, hole)   // → Terrain
```

All names and designs are original and fictional. Nine holes each, par 34 to 37, with at least two par 3 and one par 5. Par 3: 110 to 200 m. Par 4: 250 to 410 m. Par 5: 430 to 510 m. The three settings must look and play differently: links (wind 5 to 9 m/s, firm, pot bunkers, sea, few trees), parkland (wind 1 to 3 m/s, soft, tree-lined, ponds), canyon (wind 2 to 5 m/s, firm, elevation changes, rock, waste areas, dry washes as penalty areas using the `water` surface).

```js
Course = { id, name, setting: 'links'|'parkland'|'canyon'|'range', description, par, lengthM,
  stimp: number,          // green speed in feet, 8 to 11
  firmness: number,       // 0..1
  theme: { … },           // private to courses-render (colours, sky, fog)
  holes: Hole[] }

Hole = { number: 1..9, name: string, par: 3|4|5, lengthM: number,
  bounds: { minX, maxX, minZ, maxZ },        // playable rectangle, at least 30 m margin round the hole
  tees: [{ id: 'main', pos: [x, z] }],       // the game uses tees[0]
  pin: [x, z],
  centerline: [[x, z], …],                   // tee, each dogleg corner, pin
  wind: { speed, dirDeg },                   // fixed per hole
  teeBox: Polygon,
  fairway: Polygon[],
  green: { polygon: Polygon, center: [x, z], tilt: { dirDeg /* downhill bearing */, percent }, undulations: [{ pos: [x, z], radius, height }] },
  bunkers: [{ polygon: Polygon, depth }],
  water: [{ polygon: Polygon, level }],      // level = y of the surface
  waste: Polygon[],
  ob: Polygon[],                             // out of bounds areas inside the rectangle
  obstacles: Obstacle[],
  elevation: { … } }                         // private to courses-render

Obstacle =
  { kind: 'tree', pos: [x, z], trunkRadius, trunkHeight, canopyRadius, canopyY /* centre height above ground */ }
| { kind: 'rock', pos: [x, z], radius, height }
| { kind: 'bush', pos: [x, z], radius, height }      // treated like a low canopy
```

The range hole has `par: 0`, a flat tee, calm wind, `pin` on the nearest target, and `targets: [{ pos: [x, z], distanceM, radiusM }]` at 50, 100, 150, 200 and 250 m. Bounds about 140 m wide and 330 m long. Each target is a small green.

```js
Terrain = {
  course, hole, bounds,
  heightAt(x, z)     // → y in metres. Continuous. Outside bounds: clamped to the edge value
  normalAt(x, z)     // → [nx, ny, nz] unit vector, ny > 0
  surfaceAt(x, z)    // → SURFACE id
  obstacles          // Obstacle[] with y added: each has base: heightAt(pos)
  waterLevelAt(x, z) // → y of the water surface, or null when not over water
}
```

- `surfaceAt` priority: outside bounds → `ob`; `ob` polygons; `water`; `green`; `bunker`; `tee`; `fringe` (within 1.5 m outside the green polygon); `fairway`; `waste`; else `rough`.
- `heightAt` includes green tilt and undulations, bunker depth, and banks down to water. Green slopes stay between 0.5 and 4 percent near the pin. The pin sits on a spot with under 2 percent slope.
- `heightAt` and `surfaceAt` are called thousands of times per shot. `heightAt` must cost under 2 microseconds (sample a precomputed grid of 1 m or finer with bilinear interpolation; finer on the green). `surfaceAt` may use a precomputed grid of 0.5 m. The mesh in `world.js` must be built from the same `heightAt`, so the ball never floats or sinks.
- Pure: no three, no DOM. `tests/course.test.mjs` checks every hole: par and length ranges, tee on `tee`, pin on `green`, centerline on dry land at its points, bounds contain everything, no NaN heights, obstacles off the green and tee.

## 8. Rendering (`public/js/render/world.js`)

```js
export function createWorld(canvas)   // → world
world.scene, world.camera, world.renderer      // THREE.Scene, THREE.PerspectiveCamera, THREE.WebGLRenderer. game-ui moves the camera.
await world.loadHole(course, hole, terrain)    // builds ground mesh, surfaces, water, trees or rocks, sky, light, flag, tee markers. Disposes the previous hole.
world.setBall(id, pos | null, { color } = {})  // id: 1 | 2 (seat). null hides it
world.setTrail(id, points | null, { color } = {})   // points: ShotResult.points or a slice of it while animating
world.clearTrails()
world.setAimLine(from | null, aimDeg, lengthM) // thin line on the ground from the ball
world.setGreenGrid(visible)                    // slope grid on the green for putting
world.setWind(wind)                            // flag and any moving grass or water
world.render(dtSec)                            // draws world.camera to the full canvas
world.renderInset(camera, { x, y, w, h })      // draws the same scene again into a rectangle in css pixels (for the swing replay)
world.resize(width, height)
world.dispose()
```

Low-poly original look, flat or vertex colours, at most 150 000 triangles per hole, instanced trees and rocks, one directional light with a shadow map of at most 2048 px, pixel ratio capped at 1.5. Aim for 60 fps on an integrated GPU. The three settings need clearly different palettes, sky and vegetation.

## 9. Body capture (`public/js/body/`)

Camera setup the host page tells players: **"Stand 2.5 to 3 m from the laptop. Face the screen. Your whole body must be in view."** This is a face-on view. The target is to the camera's right for a right hander and to its left for a left hander.

```js
PoseFrame = {
  t: number,                       // host time, ms
  lm: [[x, y, z, v], … × 33],      // MediaPipe pose landmark order. Figure space, metres, origin at the middle of the hips
  img: [[x, y], … × 33] | null }   // normalised image coordinates, for a 2D overlay
```

**Figure space**: +Y up, +X = camera's right, +Z = toward the camera. Convert MediaPipe `worldLandmarks` as `[x, −y, −z]`. `v` is visibility 0..1. With a player facing the camera, a right hander's target direction is +X.

```js
PoseRecording = { frames: PoseFrame[], t0: number, t1: number, fps: number, source: 'camera' | 'synthetic' }

// capture.js
export function createBodyCapture({ modelPath = '/vendor/models/pose_landmarker_lite.task', wasmPath = '/vendor/mediapipe/wasm', maxFps = 30, bufferMs = 12000 } = {})
// → capture:
await capture.start({ source = 'camera' } = {})   // 'camera' | 'synthetic'. → { ok: boolean, reason: null | 'no_camera' | 'denied' | 'model_failed' }
capture.stop()
capture.setActive(on)            // false pauses pose detection (the video keeps playing). The game turns it on only around a swing
capture.status                   // 'off' | 'starting' | 'running' | 'error'
capture.source                   // 'camera' | 'synthetic' | null
capture.videoEl                  // <video> element with the camera picture, or null. game-ui places it in the HUD
capture.onFrame(cb)              // cb(PoseFrame). → unsubscribe
capture.latest()                 // → PoseFrame | null
capture.clip(t0, t1)             // → PoseRecording from the ring buffer (host time)
capture.playSynthetic({ handed = 'R', startT, backswingMs = 750, downswingMs = 250, followMs = 500 })
                                 // synthetic source only: feeds a canned swing into the same buffer and onFrame path, timed in host time

// synthetic.js (pure)
export function syntheticSwingFrames({ handed = 'R', startT = 0, backswingMs = 750, downswingMs = 250, followMs = 500, fps = 30 } = {})   // → PoseFrame[]

// metrics.js (pure)
export function computeBodyMetrics(recording, { addressT, topT, impactT, handed })   // times in host ms → BodyMetrics

BodyMetrics = {
  valid: boolean, reason: null | 'no_frames' | 'low_visibility' | 'too_few_frames',
  hipTurnDeg: number,              // hip line rotation at the top relative to address. + = turned away from the target
  shoulderTurnDeg: number,         // same for the shoulder line
  xFactorDeg: number,              // shoulderTurnDeg − hipTurnDeg at the top
  hipAtImpactDeg: number,          // same sign rule, so open hips at impact are negative
  shoulderAtImpactDeg: number,
  spineTiltDeg: number,            // forward bend at address, 0 = upright
  swayM: number,                   // largest sideways move of the hip centre in the backswing. + = away from the target
  headMoveM: number,               // largest move of the head from address to impact
  confidence: number,              // 0..1 from landmark visibility
  frames: number,
  series: { t: number[], hipDeg: number[], shoulderDeg: number[] } }

// figure.js (imports three)
export function createFigure({ color = '#e8553a' } = {})
// → figure:
figure.group                     // THREE.Group in figure space, feet near y = 0. game-ui adds it to world.scene
figure.setPose(frame)            // show one PoseFrame (live mirror at address)
figure.play(recording, { speed = 1, loop = false, onDone = null } = {})
figure.stop()
figure.update(dtSec)             // advance the replay. Call every frame
figure.playing                   // boolean
figure.progress                  // 0..1 through the recording
figure.placeAtBall(ballPos, aimDeg, handed, terrain)   // moves and turns the group so the figure stands at address beside the ball, feet on the ground, target side toward aimDeg
figure.setVisible(on)
figure.dispose()
```

- GPU delegate first, CPU if it fails. `runningMode: 'VIDEO'`, `numPoses: 1`. Request 640×480 at 30 fps. Smooth landmarks lightly (for example a one-euro filter); do not add more than 50 ms of lag.
- The figure is an original simple body: capsule or box limbs, a head, and a club in the hands drawn from the wrists. It hides limbs with visibility under 0.3 instead of drawing them in wrong places.
- Hip and shoulder turn from a face-on camera come from the depth difference between left and right landmarks, which is noisy. Use the horizontal (X, Z) direction of each line, median filter over 5 frames, and report `confidence` honestly.
- With no camera the game still works: `start` returns `ok: false` and game-ui falls back to `source: 'synthetic'` only in debug mode, else hides the figure and body numbers.

## 10. Game and UI (`public/index.html`, `public/js/game/`)

game-ui owns boot, lobby, mode select, turn order, HUD, cameras, scorecards, sound and the debug input. It is the only module that calls the others. The HUD is DOM over the canvas.

### 10.1 Flow

1. **Boot** (`main.js`): `createWorld(canvas)`, `createHostLink()`, `link.connect()`, `createBodyCapture()`. With `?debug=1` also start debug input.
2. **Lobby**: QR code from `session.primaryUrl` (vendored qrcode), the code and typed URL `https://<ip>:8443/j/<CODE>`, two seat cards from `link.seats` (name, connected, sensor status, calibrated or not), a "Free seat" button per seat (`link.kick`), camera preview with the setup line from section 9, and a "Calibrate" button per seat. Phones in the lobby get `screen: 'lobby'`.
3. **Calibrate** (per seat): phone `screen: 'calibrate'`, club driver. Collect 3 valid swings through the normal armed flow, `computeCalibration`, `link.setCalibration`. Show each swing's raw speed.
4. **Mode select** on the laptop: Range, or one of the three courses from `listCourses()`. A course needs two seated players. The range needs one.
5. **Range**: `getRange()`. Any seated player who presses `ready` takes the tee until their shot ends. Every shot shows the full numbers panel (10.3) and keeps the last 10 trails.
6. **Course**: two-player stroke play over 9 holes with `rules.js`. After each hole show the scorecard; `ok` from either phone or Enter continues. After hole 9 show the final scorecard and the winner, then back to the lobby.

### 10.2 One stroke, exact calls

```
terrain = createTerrain(course, hole)            once per hole; await world.loadHole(course, hole, terrain); world.setWind(hole.wind)
turn starts for seat s with ball at pos:
  surface = terrain.surfaceAt(pos[0], pos[2])
  clubId  = suggestClub(groundDist(pos, hole.pin), surface)          player may change it with 'club' buttons (stepClub)
  aimDeg  = bearing to the pin, or to the next centerline point when the pin is out of reach   'aim' buttons change it by AIM_STEP_DEG
  link.sendState(s, { screen: 'turn', armed: false, buttons: ['aim','club','ready'], … }); other seat gets 'waiting'
  world.setAimLine(pos, aimDeg, club.typicalCarryM); world.setGreenGrid(surface === 'green'); link.haptic(s, 'turn')
'ready' button:
  detector = createSwingDetector({ clubId, calibration: seat.calibration || DEFAULT_CALIBRATION }); detector.reset()
  capture.setActive(true); link.sendState(s, { screen: 'armed', armed: true, buttons: [] , … })
  start the ARM_TIMEOUT_MS timer (Esc also disarms). On timeout go back to 'turn'.
'samples' event for seat s:
  for each event of detector.push(msg.s, { gap: msg.gap }):
    'address'      → link.haptic(s, 'address'); play the address tone; HUD "Swing when ready."; figure.setPose live
    'address_lost' → HUD "Hold still to address."
    'swing' with result.valid false → HUD short reason, link.haptic(s, 'error'), stay armed, restart the timer
    'swing' with result.valid true  → continue below
valid swing:
  link.sendState(s, { screen: 'result', armed: false, … }); link.haptic(s, 'impact')
  lie    = { surface, normal: terrain.normalAt(pos[0], pos[2]), aimDeg }
  launch = computeLaunch(result, getClub(clubId), lie, { seed })
  shot   = simulateShot(launch, { pos, aimDeg }, { terrain, wind: hole.wind, pin: hole.pin, stimp: course.stimp, firmness: course.firmness, seed })
  seed   = hashSeed(`${course.id}:${hole.number}:${seat}:${strokeNumber}:${Math.round(result.impactT)}`)
  animate: each frame world.setBall(s, point at time) and world.setTrail(s, points so far); camera follows; play at real time (putts too)
  body:  toHost = (t) => link.toHostTime(s, t)
         rec = capture.clip(toHost(result.addressT) − 300, toHost(result.endT) + 300); capture.setActive(false)
         metrics = computeBodyMetrics(rec, { addressT: toHost(result.addressT), topT: toHost(result.topT), impactT: toHost(result.impactT), handed: result.handed })
         figure.placeAtBall(pos, aimDeg, result.handed, terrain); figure.play(rec, { loop: true })   shown in an inset with world.renderInset, or full screen on the range
  after the ball stops: rules.applyShot(state, s, shot) → strokes, penalty, next position or holed; HUD numbers; next turn
```

For putts skip the body metrics (show the figure replay only).

### 10.3 Numbers shown after every shot

Range: all of these. Course: a compact row (carry, total, head speed, face to path, offline) with the rest on a key press (Tab).

Swing: head speed, face to path, path, face, attack, tempo ratio, quality flags in plain words (for example "Sensor hit its limit. Speed is an estimate."). Ball: ball speed, smash, launch angle, spin, spin axis, carry, total, apex, offline, landing angle. Body: hip turn, shoulder turn, X-factor, hips at impact, sway, head move, with "Low confidence" when `confidence < 0.5`.

### 10.4 Rules (`rules.js`, pure)

```js
export function createRound(course, players /* [{ seat, playerId, name }] */)   // → state
export function nextToPlay(state)          // → seat | null when the hole is finished
export function applyShot(state, seat, shot /* ShotResult */)   // → { strokes, penalty, holed, pickedUp, nextPos }
export function startHole(state, holeIndex)                      // sets balls on the tee and the order
export function holeFinished(state)        // → boolean
export function scorecard(state)           // → { players: [{ seat, name, holes: number[], total, toPar }], pars: number[], leader: seat | null }
```

- Order on the first tee: seat 1 then seat 2. On later tees the lower score on the previous hole goes first; a tie keeps the previous order. After the tee shots the ball farther from the pin plays next. A holed player waits.
- Each swing counts 1 stroke. Water adds 1 and play continues from `shot.next.pos`. Out of bounds adds 1 and the stroke is replayed from the same place.
- At `MAX_STROKES_PER_HOLE` the ball is picked up and the score for the hole is 10.
- Lower total wins. Equal totals is a tie.

### 10.5 Cameras (game-ui moves `world.camera`)

Address view (behind the ball, 4 m back and 2 m up, looking along `aimDeg`), flight follow (tracks the ball, never below `terrain.heightAt + 0.5`), landing view for approach shots (near the green looking back), putt view (low behind the ball, toward the pin), hole flyover at the start of each hole along `centerline`, and a replay inset camera that looks at the figure from face-on or down the line.

### 10.6 Debug input and fixtures (`debug-input.js`, active with `?debug=1`)

Debug input enters at the host link, so everything above the network is the same code path as a real phone.

- Empty seats become local seats: `link.addLocalSeat(1, 'Debug 1')`, `link.addLocalSeat(2, 'Debug 2')`.
- Keys act for the seat whose turn it is (in the lobby and range: the last seat chosen with keys 1 or 2):
  - Enter: `button ready` (in scorecards: `ok`). Left / Right: `button aim` −1 / +1. Up / Down: `button club` −1 / +1.
  - Hold Space: power rises from 0 to 110 percent over 1.5 s. Release: `generateSwing({ clubId, rawHeadSpeed: power × 40, faceDeg, pathDeg, t0: performance.now(), seed })` (putter: `rawHeadSpeed = power × 4`). The samples go out through `link.injectLocal({ type: 'samples', … })` in batches of 3 at real time, `seq` from 0, so the detector sees address, then the swing.
  - `[` / `]`: debug face −1 / +1 degree. `;` / `'`: debug path −1 / +1 degree. Shown in a small debug panel.
  - F: fetch `/fixtures/swings/index.json`, play the next fixture the same way (shift its `t` to start at `performance.now()`).
  - R: download the raw samples of the last real swing as a fixture JSON (`source: 'recorded'`).
  - Esc: disarm.
- These keys also work for real seats without debug mode: Left, Right, Up, Down, Esc. This lets the other player set aim and club from the laptop when the phone is in a sock.
- When a debug swing is injected and `capture.source === 'synthetic'`, call `capture.playSynthetic({ handed, startT, backswingMs, downswingMs })` with the same timing so the figure and body numbers work without a camera.
- All of game-ui must run with no phones and no camera in debug mode.

### 10.7 Sound

Small WebAudio tones made in code: address ready, impact (louder with ball speed), ball in hole, penalty. No audio files.

## 11. Clubs

From `shared/clubs.js`. Reference player: 40 m/s driver, fairway lie, calm, flat.

| id | Club | Loft | Length m | Ref head speed m/s | Typical carry m | Typical total m |
|---|---|---|---|---|---|---|
| DR | Driver | 10.5 | 1.15 | 40.0 | 200 | 220 |
| 3W | 3 wood | 15 | 1.09 | 38.5 | 185 | 200 |
| 5W | 5 wood | 18 | 1.07 | 37.5 | 172 | 184 |
| 4H | 4 hybrid | 22 | 1.02 | 36.5 | 163 | 173 |
| 5I | 5 iron | 25 | 0.97 | 35.5 | 150 | 159 |
| 6I | 6 iron | 28 | 0.955 | 35.0 | 141 | 149 |
| 7I | 7 iron | 32 | 0.94 | 34.3 | 132 | 139 |
| 8I | 8 iron | 36 | 0.93 | 33.5 | 121 | 127 |
| 9I | 9 iron | 40 | 0.915 | 32.7 | 110 | 115 |
| PW | Pitching wedge | 45 | 0.90 | 32.0 | 99 | 103 |
| GW | Gap wedge | 50 | 0.90 | 31.5 | 87 | 90 |
| SW | Sand wedge | 56 | 0.895 | 31.0 | 73 | 75 |
| LW | Lob wedge | 60 | 0.89 | 30.5 | 60 | 61 |
| PT | Putter | 3 | 0.86 | n/a | n/a | n/a |

`stepClub(id, +1)` moves toward the putter, `−1` toward the driver. `suggestClub(distanceM, surface)` gives the putter on the green, otherwise the shortest club that reaches.

## 12. Easy to miss

- `rotationRate.alpha` is about **z**, `beta` about **x**, `gamma` about **y**, in degrees per second. Samples carry rad/s in x, y, z order.
- iOS reports `accelerationIncludingGravity` with the opposite sign to Android. Normalise on the phone.
- iOS needs `DeviceMotionEvent.requestPermission()` inside a tap handler. Android Chrome needs HTTPS only.
- `wind.dirDeg` is where the wind blows **toward**. North is **−Z**.
- Left/right signs are in ball-flight terms (+ = right of target), never in "open/closed" terms, so left handers need no special case outside swing analysis and `figure.placeAtBall`.
- Swing times are phone time. Pose times are host time. Convert with `link.toHostTime`.
- `three.module.js` imports `./three.core.js`; both are vendored and must stay side by side.
- Pure modules cannot import `three` or use bare specifiers, or Node tests fail.
- A seat is never freed by a disconnect. The server replays cached `state` on resume.
- While armed the phone ignores touches, so the host must always end the armed state (swing, timeout or Esc).
- `server.js` must export `startServer` and only auto-start when run directly (`import.meta.url` check), so tests can import it.
