# SPEC notes

Builders append dated notes here when the spec is wrong or missing something. Format:

`YYYY-MM-DD owner: gap, and the choice made.`


## camera-phone part (added by owner request, integrator please wire)

2026-12-14 camera-phone: a spare phone (Pixel 8a) on a stand can be the body camera instead of the laptop webcam. It runs the pose landmarker itself and sends only pose frames. All of it is in new files. Nothing in another owner's file was touched, so the wiring below is still to do.

### Files (all owned by camera-phone)

```
public/camera.html                    camera phone page (styles inline)
public/js/camera/camera-main.js       page logic: rear camera, pose tracker, preview, framing check, wake lock
public/js/camera/cam-link.js          createCamLink, createClockSync. No DOM
public/js/camera/pose-convert.js      figure space conversion, smoothing, down the line rotation, framing check. Pure
public/js/camera/cam-protocol.js      CAM_MSG, CAM_STORAGE, CAM_TIMING, VIEW. Pure
public/js/camera/remote-capture.js    host adapter: withCameraPhone, createRemoteCamera, cameraJoinUrl
server/camera-relay.js                createCameraRelay: the whole server side of this part, pure logic
scripts/check-camera-relay.mjs        check script with a fake camera and a fake host
tests/camera-phone.test.mjs           runs under npm test, needs no server.js and no browser
```

### 1. Server (server/server.js): 7 lines

The relay logic is finished in `server/camera-relay.js`. It only needs `conn.send(msgObject)` and `conn.close(code)`. This exact patch was applied to a scratch copy of the current server.js and the check script passed against it:

```js
import { createCameraRelay } from './camera-relay.js';                                  // with the other imports
const cameraRelay = createCameraRelay({ hasSession: (code) => !!store.get(code) });     // right after `const store = createSessionStore(...)`
cameraRelay.onClose(conn);              // in makeConn(): inside conn.close(), before unbind(conn)
cameraRelay.onClose(conn);              // in connectionLost(conn), after unbind(conn)
if (cameraRelay.handle(conn, msg)) return;   // in handleMessage(), right after the `typeof msg.type !== 'string'` check, before the switch
cameraRelay.moveSession(oldCode, session.code);   // in onNewSession(), after `conn.code = session.code`
cameraRelay.close();                    // in close(), next to clearInterval(pruner)
```

`/camera.html` is already served because server.js serves every file under `public`. Optional: print the camera link at start, and add a redirect `/c/<CODE>` to `/camera.html?c=<CODE>` like `/j/<CODE>`.

If you would rather write the relay into server.js by hand, this is the protocol it must speak. New role "camera" (one per session, not a seat, never takes or frees a seat) and new role "watcher" (the host page adapter, on its own second socket to `/ws`, any number per session). JSON text frames like every other message.

| direction | type | exact fields | server action |
|---|---|---|---|
| camera → server | `cam_hello` | `v: 1, code, cameraId, name, ua` | Unknown code: `error` `no_session`. Else bind as the session's camera. If another socket is the camera, close it with `CLOSE.REPLACED` (4001). Answer `cam_welcome`. Send `cam_state` to watchers. |
| server → camera | `cam_welcome` | `code, cameraId, name, watching: boolean, active: boolean` | `watching` = at least one watcher is connected. `active` = last `cam_ctl.active` for the session, default true. Sent again with the new `code` after `new_session`. |
| camera → server | `ping` | `t` | Answer `pong` `{ t, serverT: Date.now() }`. Same as the existing ping. This is the clock sync source. |
| camera → server | `pose` | `seq, tSend, f: PoseFrame[]` | Relay to every watcher exactly as received. Do not add, drop or round fields. |
| camera → server | `cam_status` | `camFps, trackFps, settingsFps, width, height, delegate, model, view, framing, wakeLock, active, captureClock, rttMs, visible` | Relay as received, keep the last one for `cam_state.status`. |
| watcher → server | `cam_watch` | `v: 1, code` | Unknown code: `error` `no_session`. Else add as watcher, answer `cam_state`, send the camera `cam_ctl` with `watching: true`. |
| server → watcher | `cam_state` | `code, connected: boolean, cameraId: string\|null, name, status: last cam_status\|null` | Sent on `cam_watch`, camera join, camera socket close, and when the camera is silent for `SEAT_OFFLINE_MS`. |
| watcher → server | `cam_ctl` | `active: boolean` | Keep per session. Send the camera `cam_ctl`. |
| server → camera | `cam_ctl` | `active: boolean, watching: boolean` | Sent when a watcher changes `active`, and when the number of watchers changes. |

In `pose`, each frame is the PoseFrame of SPEC.md section 9, `{ t, lm: [[x, y, z, v] × 33], img: [[x, y] × 33] | null }`, in figure space. The one difference on the wire: `t` (and `tSend`) are **server epoch ms**, the shared timebase. The host adapter turns `t` into host time (`performance.now()` of the host page), so every frame the game sees is a normal PoseFrame. A batch is 1 to 3 frames, about 4 KB, sent every 50 ms. `seq` rises by 1 per batch for the life of the camera page.

Clock alignment: the camera and the host adapter each ping the server (8 quick pings after connect, then one every `PING_MS`) and take `offset = serverT − (tSent + roundTrip / 2)` from the fastest round trip of the last 30 s. Camera frame time = capture time from `requestVideoFrameCallback` + camera offset. Host time = frame time − host offset. The swing phone timeline goes through `link.toHostTime` as before, so both end in host time.

### 2. Host page (game-ui): one call

In `public/js/game/main.js` (or wherever `createBodyCapture()` is called), wrap the capture once and use the wrapper everywhere:

```js
import { withCameraPhone } from '../camera/remote-capture.js';
const capture = withCameraPhone(createBodyCapture(), { link });   // link = createHostLink() result
```

The wrapper has the full capture interface of SPEC.md section 9 (`start`, `stop`, `setActive`, `status`, `source`, `videoEl`, `onFrame`, `latest`, `clip`, `playSynthetic`). Recorder, figure and metrics need no change. It reads `link.session.code` and listens to `link.on('session')`, so create it after or before `link.connect()`, both work. Behaviour:

- Camera phone connected: its frames are used, `status` is `'running'`, `source` is `'camera'`, `videoEl` is `null` (no video leaves the phone), the laptop capture gets `setActive(false)`. `start()` returns `{ ok: true }` without opening the webcam.
- Camera phone dropped (socket closed, or silent for 4 s): the wrapper goes back to the laptop capture. If the webcam was never opened it calls the real `capture.start()` now. If that fails the wrapper reports the laptop capture's `status`, so the game hides the figure as it does today.
- `setActive(on)` reaches the phone as `cam_ctl`. Between swings the phone tracks at 5 frames a second to stay cool and still sends those frames, so `latest()` and the lobby preview stay live.

Three things game-ui must respect, please check them:

1. Do not keep the result of `capture.start()` from boot as "there is a camera". The phone can join later. Ask `capture.status === 'running'` at the time of the swing, or listen to `capture.onSourceChange(cb)`; `cb({ origin, status })`, `origin` is `'phone' | 'webcam' | 'synthetic' | null`.
2. Do not cache `capture.videoEl`. When `capture.origin === 'phone'` show `capture.previewEl` instead (a 270 × 360 canvas with the live skeleton, made on first read).
3. `capture.clip()` right at the swing event can miss the last frames by up to about 100 ms of network and batching. If the follow-through looks cut, take the clip 150 ms later. The laptop webcam path has the same issue to a smaller degree.

Extras on the wrapper: `capture.origin`, `capture.phone` (`{ live, connected, cameraId, name, status, stats, rttMs }`, `status` is the last `cam_status` with the measured frame rates), `capture.previewEl`, `capture.setupLine`, `capture.cameraUrl()`, `capture.onSourceChange(cb)`, `capture.dispose()`.

### 3. Host lobby: second QR

Show a second, smaller QR in the lobby labelled "Camera phone (optional)":

```js
import { cameraJoinUrl } from '../camera/remote-capture.js';
const url = cameraJoinUrl(link.session);    // https://<lan-ip>:8443/camera.html?c=<CODE>, or capture.cameraUrl()
```

Render it with the vendored qrcode like the player QR. Typed form: `https://<ip>:8443/camera.html?c=<CODE>`. The page also has a code box, so `https://<ip>:8443/camera.html` alone works. Next to it show one line from `capture.phone`: "Camera phone connected. 60 frames a second, tracking 45." or "No camera phone. The laptop camera is used." When the phone is the source, replace the webcam setup line of section 9 with `capture.setupLine`: "Put the camera phone on a stand 3 to 4 m from the player at hip height. The whole body must be in view."

Do not put the camera link in a seat QR. A camera is not a player. Identity is `localStorage['swinggolf.cameraId']`, last code in `'swinggolf.cameraLastCode'`. These do not collide with the keys in `STORAGE`.

### 4. Body capture (body-capture): please compare, no call needed

The phone builds frames as section 9 says: `worldLandmarks` as `[x, −y, −z]`, `v` = visibility, light one-euro smoothing (`public/js/camera/pose-convert.js`). If `body/capture.js` does anything more to a frame before `onFrame` (re-centre on the hips, scale, a different filter), the two sources will differ a little. In that case the simplest fix is to apply the same step to remote frames inside `createRemoteCamera().onPose` in `remote-capture.js`.

Down the line view (chosen on the phone): the phone turns the landmarks a quarter turn about the vertical so the frames still follow the face on convention of section 9 (player faces +Z, a right hander's target is +X). `metrics.js` needs no change. `img` stays the raw picture, so a 2D overlay shows the real view. The view is in `capture.phone.status.view` (`'face_on' | 'down_the_line'`).

### 5. How to run the check

```
node scripts/check-camera-relay.mjs               starts server/server.js on a free port with temp dirs, fake host + fake camera
node scripts/check-camera-relay.mjs --url wss://localhost:8443/ws     against a running server (makes its own session, or pass --code)
node scripts/check-camera-relay.mjs --self-test   relay module, cam-link.js and remote-capture.js against a built-in server
```

Exit 0 = pass, 1 = fail, 2 = "relay not implemented yet". Today the first form prints "relay not implemented yet" (exit 2), which is right until the 7 lines of part 1 are in. `--self-test` and `tests/camera-phone.test.mjs` pass now.

### 6. Limits to keep honest on screen

- A browser camera gives 30 or 60 frames a second. The 240 frame slow motion mode of the camera app is not available to a web page. The camera page says so.
- Not tried on a real Pixel: the 60 fps request, GPU tracking speed, `captureTime` on Android, manual shutter, heat over a long round. The page shows the measured numbers so this can be read off the phone on first use.
- Only `pose_landmarker_lite.task` is vendored. The page moves to the full model by itself only if `public/vendor/models/pose_landmarker_full.task` exists and the phone tracks at camera rate with time to spare, and goes back to lite if the rate drops.
- No fallback transport (SSE) for the camera page. It needs `wss`, which Chrome on Android allows after the certificate warning is accepted once.

## game-ui

2026-12-14 game-ui: `rules.startHole(state, holeIndex)` has no way to know the tee height. Added an optional third argument `terrain`; without it the ball starts at y = 0. Also exported `winner(state)` and `scoreName(strokes, par)`.

2026-12-14 game-ui: `AIM_STEP_DEG` (1 degree) is 17 cm of aim at 10 m, too coarse on the green. With the putter selected the aim buttons move a quarter of the step (0.25 degree). Every other club uses the full step.

2026-12-14 game-ui: the range must keep the last 10 trails but `world.setTrail(id, …)` is described with seat ids only. The range calls `world.setTrail('range-0' … 'range-9', points, { color })` for finished shots and clears the seat trail. courses-render: please accept any id as a key. If that call throws, the game keeps only the seat trail.

2026-12-14 game-ui: the game adds `figure.group` to `world.scene` and adds it again after every `world.loadHole`. For the replay inset it uses `world.camera.clone()` as the second camera and reads `figure.group.position` as the point to look at. The inset alternates face-on and down the line every 5 s.

2026-12-14 game-ui: `capture.clip` runs 0.2 s after the swing event, not at it, so the end of the follow-through is in the buffer. `capture.status === 'running'` is read at each swing and `capture.videoEl` is read on every lobby draw, never cached.

2026-12-14 game-ui: the phone is not sent a new state while armed (a second `armed: true` state could restart its sample `seq`). Address is signalled by haptic and tone only. Extra PhoneState uses: `waiting` with an `ok` button during the hole flyover (skips it), `result` with an `ok` button after a shot (skips the 5 s wait) and on scorecards.

2026-12-14 game-ui: the camera-phone wiring asked for above (wrap the capture with `withCameraPhone`, second lobby QR, `previewEl`) is NOT done in game-ui. It imports another owner's private file, the server relay is not in, and it is outside the agreed scope of this part. Integrator: the one place to wrap is `capture = cap.createBodyCapture()` in `public/js/game/main.js`.

2026-12-14 game-ui: `main.js` loads every other owner's module with a dynamic `import()` and falls back per module (no 3D world, an offline local link in `game/local-link.js`, no body capture), so a missing module turns one feature off and the page still starts.

## server-phone part

2026-12-14 server-phone: `session.urls` is not defined beyond `string[]`. Choice: phone base URLs, the same list as `/api/info` (`https://<ip>:<port>`, best address first). The typed join URL is `${session.urls[0]}/j/${session.code}`. `primaryUrl` is `${session.urls[0]}/phone.html?c=<CODE>`.

2026-12-14 server-phone: the task asked for a check script under `scripts/`, which is not in the file tree. Added `scripts/check-reconnect.mjs` (`--quick` for short timings). Private helpers added in folders I own: `server/lan.js` (LAN addresses) and `public/js/phone/phone-link.js` (hello, reconnect, heartbeat; used by the phone page and by `tools/fake-phone.mjs`, so the Node checks run the phone's own reconnect code).

2026-12-14 server-phone: `startServer` takes one more optional field, `timing`, that overrides `TIMING` values. Tests use it so a "long silence" takes under a second. `createHostLink` takes an optional second argument `{ WebSocketImpl, storage, now }` for Node tests, and the link also has `close()`, `connected`, and an `'error'` event. Nothing else in the signatures changed.

2026-12-14 server-phone: `PhoneState.rev`. A reloaded host page would start counting from 1 again and the phone would ignore every state. Choice: `link.sendState` uses `max(previous + 1, Date.now())`, the phone takes the state inside `welcome` without checking rev, and it forgets its rev when `host_status` says the host is back. game-ui needs to do nothing.

2026-12-14 server-phone: `samples.seq` across a reconnect. The phone keeps up to 3 s of batches while its socket is down and sends them after `welcome` with the original `seq` and `t` values, so a short drop in the middle of a swing loses nothing and gives no gap. `tSend` is the real send time, so `toHostTime` stays right. A phone page that reloads while armed starts again at `seq` 0; the host link reports that as `gap: true` when the old stream was still running under 1 s before.

2026-12-14 server-phone: two cases the spec does not cover. (1) The same player open in two tabs, or two host pages on one code: the older one gets close code `CLOSE.REPLACED` and does not reconnect by itself (it would fight the newer one forever). It reconnects when its page is shown again or tapped. The host link reports this as `status` `{ connected: false, replaced: true }`. (2) A phone sits on an old code whose laptop page is gone while the laptop has a newer game: after 5 s of "Waiting for the laptop." the phone shows a "Join game XXXX" button from `/api/info`. `/api/info` `code` is the session with a connected host when there is one.

2026-12-14 server-phone: extras inside the spec's intent. Plain `http://` on port 8443 is redirected to `https://` (people type the address without it). When the laptop's address changes while the server runs, the certificate is remade and swapped in without a restart, and the host gets a new `session` message. A remade certificate keeps the addresses of the old one, so going back and forth between two networks does not remake it each time. The server host socket is checked with WebSocket protocol pings, not app pings, because a host tab in the background has slow timers. The phone keeps `playerId` in a cookie as well as `localStorage`.

2026-12-14 server-phone: the camera-phone wiring asked for above (7 lines in `server/server.js`) is NOT applied. It is outside this part's agreed scope. The hook points it names (`makeConn`, `connectionLost`, `handleMessage`, `onNewSession`, `close`) exist with those names. Sockets with no role are closed after `SOCKET_DEAD_MS` without a message, so camera and watcher sockets must keep pinging.

## body-capture

2026-12-14 body-capture: `playSynthetic` and `syntheticSwingFrames` do not say what `startT` is. Choice: `startT` is the moment the backswing starts, after the still address. `debug-input.js` already calls it that way (`t0 + addressMs`). The synthetic source writes still address frames before `startT` and holds the finish for 1.5 s after the swing. `playSynthetic` returns `{ startT, topT, impactT, endT }`.

2026-12-14 body-capture: world landmarks have their origin at the hips, so sway and head move cannot come from `lm`. `computeBodyMetrics` takes them from `img`, scaled to metres with the body's own width and height at address. With `img: null` both are 0. Extra fields on BodyMetrics (the spec fields are unchanged): `estimated: { spineTilt, sway, headMove }` (false = not measured, do not show), `topT` (body top in host ms), `syncMs` (body top minus phone top).

2026-12-14 body-capture: turn numbers. Small turns use landmark depth. Large turns use how much the hip or shoulder line has narrowed in the picture and take only the direction from depth, because depth from one camera is weak. The top value is the largest shoulder turn within 150 ms of the phone's `topT`. Impact values come from a straight line fitted to the frames within 90 ms of `impactT`. `confidence` falls with low visibility, missing frames near the top or impact, jitter in the turn lines, and when the depth and width estimates disagree.

2026-12-14 body-capture: the spec has no way to give the figure the phone's club orientation. Added, all optional: `figure.js` also exports `clubTrackFromSamples(samples, swingResult, toHostTime)` → `{ t, dir }` or null, and `figure.play(rec, { club })` takes it. Without it the club is drawn from the arm positions. Integrator: in `stroke.js` `body()` this is one line, `fig.play(rec, { speed: 0.5, loop: true, club: clubTrackFromSamples(swingSamples, result, toHost) })`, where `swingSamples` is the `samples` array of the detector's `swing` event.

2026-12-14 body-capture: other optional extras on the figure: `figure.setSpeed(x)` (slow motion while playing), `figure.seek(0..1)`, `figure.cameraFor('face' | 'line')` → `{ position, target }` in world coordinates, `figure.handed`, `figure.canned`, `figure.clubSource`. `figure.play` returns true when a replay started.

2026-12-14 body-capture: no camera. The task brief says the figure plays a canned swing when there is no camera. The spec says game-ui hides the figure outside debug mode. Choice inside this part: `figure.play(recording)` plays the canned swing in the player's handedness whenever the recording has no usable body in it (null, no frames, torso never seen), and sets `figure.canned = true`. `computeBodyMetrics` on the same recording returns `valid: false`, so no body numbers are shown. game-ui today only calls `play` when the capture is running and the clip has frames, so with no camera the figure stays hidden. Integrator: to show the canned swing with no camera, call `fig.placeAtBall(...)`, `fig.play(null, { loop: true })` in the `else` branch of `body()`.

2026-12-14 body-capture: live framing check. Not in the spec interface. Added `capture.framing()` → `{ ok, code, message }` with short messages ("Step back. Your feet are out of view.", "Good. Stay there."), `capture.setupText`, `capture.setupTips`, and the exports `checkFraming`, `SETUP_TEXT`, `SETUP_TIPS` from `capture.js`. `framing()` also works after `setActive(false)`: each call keeps a slow check (5 looks a second) alive for 1.5 s, and those frames stay out of the buffer and `onFrame`. Integrator: show `capture.framing().message` under the camera preview on each lobby draw. It is not wired in game-ui yet. Also added `capture.info` (measured fps, detect time, GPU or CPU, whether frame times come from the camera's capture clock) and `capture.lastError`.

2026-12-14 body-capture: frame times. `PoseFrame.t` is the camera capture time from `requestVideoFrameCallback` when the browser gives it, else `performance.now()` minus 45 ms. Frames are not mirrored. If the preview is mirrored with CSS, do not mirror a landmark overlay drawn from `img` separately.

2026-12-14 body-capture: pose fixture. Added `fixtures/poses/face-on-driver.json` (`format: "pose-fixture/1"`: `handed`, `times` in the recording's own ms, `recording` = a PoseRecording, `expect` ranges on BodyMetrics). It is the synthetic swing with light noise and blurred arms through impact. `tests/body.test.mjs` rebuilds it with `UPDATE_FIXTURES=1`. Private helper files in `public/js/body/`: `landmarks.js`, `filters.js`, `framing.js`, `replay.js`, `clubtrack.js`.

2026-12-14 body-capture, for camera-phone: `body/capture.js` does the same as your section 4: `[x, -y, -z, visibility]`, a one-euro filter (min cutoff 3 Hz, beta 1.5 on metres; beta 4 on image coordinates), nothing else. No re-centring or scaling.

2026-12-14 swing-analysis: attackDeg cannot be measured on its own. The phone gives rotation only, so head travel is at right angles to the shaft, and at the SPEC impact (shaft closest to its address direction) the vertical part of the travel is fixed by the path and the shaft tilt at address: tan(attack) = side x tan(tilt) x sin(path), side +1 right hander, -1 left hander. With a 35 degree tilt a path 3 left gives about 2 down, so out-to-in is steeper and in-to-out is shallower. analyzeSwing reports that geometric value. generateSwing accepts attackDeg but ignores it; the round trip holds for speed, face, path and tempo.
2026-12-14 swing-analysis: dynamicLoftDeltaDeg. Shaft lean at impact is zero by the SPEC definition of impact, so the field would always be 0. It is reported as the change in upward tilt of the face normal from address to impact, which is the loft an open face adds (about +0.6 per degree open with the driver) or a closed face removes. Sign as in SPEC: + = more loft.
2026-12-14 swing-analysis: hand speed is not added as a separate term. It is inside REF_RADIUS_M and the calibration scale, as in SPEC 5.2. The accelerometer is used only for gravity at address and for the accel_saturated flag.
2026-12-14 swing-analysis: SPEC gives no home for Node scripts of this part. Added tools/swing-fixtures.mjs (writes fixtures/swings, keeps recorded fixtures in index.json) and tools/swing-check.mjs (prints the table, --stream runs the detector). Private helpers in public/js/swing: quat.js, regime.js, fixtures.js.
2026-12-14 swing-analysis: extras beyond the SPEC signatures. generateSwing takes two more optional keys, jitterMs and rollRatio. synth.js also exports generateNonSwing (address, waggle, phone laid flat) and shaftTiltDeg. Two extra fixtures: putt-1m and iron7-draw. For the putter, generateSwing reads rawHeadSpeed as putter head speed (omega x PUTT_RADIUS_M).
2026-12-14 swing-analysis: result.addressT is the start of the still stretch before the swing, at most 1000 ms before startT (the addressT option, when given, is returned as is and samples more than 50 ms before it are ignored). endT is where the rate has died to 10 percent after impact, or the last sample.
2026-12-14 swing-analysis: detector. A 'swing' event is sent about 120 to 300 ms after impact, without waiting for the phone to stop, because a debug swing ends 500 ms after impact. A complete swing under the speed limit is sent as a 'swing' with valid false and reason 'too_slow'. Movement that never reaches half the speed limit ends in 'address_lost'. A lost batch while standing at address does not drop the address. A time jump over 120 ms between samples counts as a gap even when the link did not report one.
2026-12-14 swing-analysis: gyro limits differ between phones (1000, 2000 and about 2290 degrees per second are all in use), so the limit is read from the data (two identical neighbouring peak samples, or three within 0.05 percent) and not taken as 34.9 rad/s. A hole over 60 ms between start and impact gives reason 'gap'; one dropped 60 Hz sample is bridged.

`2026-12-14 courses-render: section 7 asks for a 1 m bilinear height grid. A 1 m mesh would pass the 150 000 triangle limit on long holes, and a coarser mesh would not match a 1 m bilinear grid, so the ball would float or sink. Choice: terrain.heightAt is a 2 m grid of triangles, refined to 0.5 m in every cell that holds a green, tee, bunker or water edge. world.js draws exactly those triangles (a test compares every ground vertex with heightAt). heightAt costs about 0.05 microseconds.`

`2026-12-14 courses-render: extra fields, all optional for other owners. Hole.routing { origin, bearingDeg } places the hole on the course plan (used for the no-crossing check, and hole.wind is one prevailing course wind turned into the hole frame). Hole.water[i] also has follow, dry, sea, bank, depth. For streams and dry washes (follow: true) the surface follows the ground and Hole.water[i].level is only a typical value, so physics should use terrain.waterLevelAt(x, z), not water.level. Obstacle.style names the drawn model. Range hole has targets as in the spec; every target is a flat circular green with a fringe.`

`2026-12-14 courses-render: additions in render/, none required by other owners. createWorld(canvas, { shadowMapSize, renderer }) takes optional settings. world.setTrail accepts any id, so the range can keep 10 trails (for example ids 'r1' to 'r10'). world.cameras holds ready camera rigs for section 10.5 (address, putt, green, landing, overhead, flyover, follow(ballPos, dt), replay(camera, ballPos, aimDeg, handed, 'face' | 'line')); pure pose functions are exported as cameraPoses. world.drawMap(canvas2d, { balls, aim }) and the exported drawHoleMap(canvas2d, course, hole, opts) draw the 2D overhead hole map for the HUD. world.getWind() returns the wind last set. Far balls and far flags are drawn larger than life so they stay visible; positions are unchanged.`

`2026-12-14 courses-render: the course check is node public/js/course/check.mjs (tools/ belongs to server-phone). It exits with code 1 on any error.`

2026-12-14 ball-physics: `typicalCarryM` for the driver (200 m at 40 m/s) and 3 wood (185 m at 38.5 m/s) is longer than published data supports (LPGA Tour average: 42 m/s head speed carries 199 m). The flight model is fitted to TrackMan tour data, so the reference driver carries 187 m and the 3 wood 173 m. Both are inside the 8 percent rule but near its edge. I did not bend the aerodynamics to reach 200.
2026-12-14 ball-physics: putt distance on a flat stimp 10 green, including the skid: putter head speed 0.7 m/s rolls 0.9 m, 1.0 rolls 1.9 m, 1.25 rolls 3.0 m, 1.5 rolls 4.3 m, 2.0 rolls 7.8 m, 2.25 rolls about 10 m, 2.5 rolls 12.4 m. Use these for putt fixtures and for the debug power bar. Distance scales with stimp / 10.
2026-12-14 ball-physics: SPEC has no cart path surface id. `physics/ground.js` has a `cartpath` entry (hard, fast) ready if a course adds one. Any unknown surface id behaves like rough.
2026-12-14 ball-physics: choices where SPEC was silent. A putt or a topped shot that never leaves the ground has `carryM: 0`, `flightTimeS: 0`, `landingAngleDeg: 0` and no `land` event. A shot ends as `ob` at its first ground contact on an `ob` surface, it is not allowed to bounce back in. Water ends the shot when the ball drops below `terrain.waterLevelAt` or touches a `water` surface. The last point of `points` is on the first 1/60 s tick after the ball stops. A bush hit is reported as a `tree` event. `wind.speed` is treated as the speed 10 m above the ground and is weaker near the ground.
2026-12-14 ball-physics: the check script the task asked for is `tools/physics-check.mjs` (a new file in the tools folder, run with `node tools/physics-check.mjs`). Private helpers in `public/js/physics/`: `aero.js`, `ground.js`, `test-terrain.js` (an analytic Terrain for tests).

## integrator

2026-12-14 integrator: camera-phone. The 7 line relay patch is applied in `server/server.js`, so `scripts/check-camera-relay.mjs` passes. The host page does not use the camera phone: no `withCameraPhone` wrap and no second QR. The agreed product records the body with the laptop webcam, so a second camera device is left for the owner to decide.

2026-12-14 integrator: wiring added. `main.js` passes `clubTrackFromSamples` to the game and `stroke.js` gives the replay the phone's club track (`fig.play(rec, { club })`). The lobby shows `capture.framing().message` after the setup line while the camera runs. With no camera and no debug mode the figure stays hidden, as SPEC section 9 says; the canned swing is not shown.

2026-12-14 integrator: view. `main.js` sets a view offset on `world.camera` (the picture is shifted up by 13 percent of the height) because the HUD covers the bottom of the screen and hid the ball at address. The inset camera clears it. The address camera looks 8 m ahead of the ball at ground level, and the putt camera looks 60 percent of the way to the hole. `cameras.address`, `putt` and `startFlight` now stop a flyover that was skipped; before, the camera kept flying for the rest of the 6 s.

2026-12-14 integrator: host page layout. The lobby join card no longer runs over the mode buttons. The Lobby button moved beside the hole card. On the range, prompts sit above the turn card so they do not cover the shot history. Body numbers in the full panel are in two columns so all 22 rows fit at 900 px height. In debug mode the debug panel is in the bottom stack during play. `index.html`, `phone.html` and `camera.html` have an empty icon link (the browser asked for `/favicon.ico` and got 404).

## fixer

2026-12-14 fixer: SPEC 5.1 and section 12 are wrong about `rotationRate`. The DeviceMotion text says alpha is about z, beta about x, gamma about y, but Chromium (`device_motion_event_pump.cc`) and WebKit (`WebCoreMotionManager.mm`) both pass the gyro's x, y, z straight into (alpha, beta, gamma). `sensors.js` now sends `wx = alpha`, `wy = beta`, `wz = gamma`. Read from browser source, not yet measured on a device. README has the device check.

2026-12-14 fixer: head speed. `analyzeSwing` caps `headSpeed` at 1.35 x `club.refHeadSpeed` (driver 54 m/s). `rawHeadSpeed` is not capped. `computeCalibration` uses the fastest valid swing, not the median (SPEC 5.4 says median). The scale clamp stays 0.5 to 2.0.

2026-12-14 fixer: detector and analysis. The still and move tests use the size of the mean rate vector over 150 ms (detector) or over 9 samples for the putter (analysis), so sensor noise and hand tremor average out. A swing is reported early only when its impact rate is at least 0.7 of the fastest rate seen and it is not `off_plane`; `too_slow` is reported when the motion has ended. A sample time more than 1 s before the last one is a reloaded phone page: the detector starts a new stream. New quality flag `face_unknown` in `shared/contracts.js`: a clipped stretch in the downswing could not be rebuilt, face, path, attack and loft are set to 0.

2026-12-14 fixer: `shared/clubs.js` (architect file) changed. `typicalCarryM` and `typicalTotalM` are now what the flight model gives for the reference swing (driver 187 / 203, 7 iron 128 / 133), so the distance shown and the suggested club match a square swing. The table in SPEC section 11 is out of date. `puttSpeedFor` in `swing/fixtures.js` uses the flight model's putt table, so `putt-3m` is 1.26 m/s and rolls 3 m.

2026-12-14 fixer: ground. Bounces after the first landing lose forward speed to the turf (`SKIP_DRAG` in `physics/ground.js`): nothing under 4 m/s along the ground, up to 40 percent at 12 m/s and more on soft ground. Calm run is unchanged within 1 m at firmness 0.5. Driver run with a 9 m/s tailwind went from 60 to 76 m down to 31 to 42 m. There is no published number behind the exact strength.

2026-12-14 fixer: game and pages. A seat that appears while the range is open is sent its turn screen. OK and Ready are ignored for the first second of a hole flyover. The replay figure is drawn only in the inset during the next turn. `capture.framing()` answers `no_person` when the camera runs and has never seen a body. Host font size follows the window height as well as its width. The phone's safety line moved into `#controls`, above Ready. On a course the full numbers panel shows the ball rows in two columns and the compact row shrinks to its hint.

## review (courses and consistency)

2026-12-14 review: camera phone. The host page now uses it. `main.js` wraps the capture with `withCameraPhone` (and passes the laptop `framing()` through, which the wrapper does not have). `game.js` keeps nothing from boot: it reads `capture.origin`, `capture.status` and `capture.phone` on every lobby draw and at every swing, listens to `capture.onSourceChange`, and gives `ui.setCamera` `capture.previewEl` while `capture.origin === 'phone'`. `ui.setLobby` gets two more fields, `camUrl` (from `cameraJoinUrl(link.session)`) and `camLine` (one sentence from `capture.phone`); drawing them is in `ui.js`. This replaces the game-ui and integrator notes above that say the wiring is not done.

2026-12-14 review: two notes above are out of date. (1) game-ui, "the phone is not sent a new state while armed": `stroke.js` does send `armed: true` states on address, address lost and a swing that was not read. This is safe: the phone restarts `seq` only when `armed` changes. (2) fixer, "The scale clamp stays 0.5 to 2.0": `calibration.js`, `analyze.js` and the tests use 0.5 to 5.0. The code is kept (a gentle indoor swing needs more than 2.0); the head speed cap of 1.35 times the club's normal speed still applies.

2026-12-14 review: physics. A full shot that left at under 0.5 degrees was put in the putt roll model at full ball speed and could run over a kilometre (2106 m in the test case). `flight.js` now keeps roll mode for putts only and gives every other shot at least 1 degree above the ground it stands on, so a topped shot skips and stops.

2026-12-14 review: course data. `validate.js` took the reach of the reference player as 220 m (driver) and 200 m (3 wood). The fixer note above retuned the clubs to 203 m and 189 m, and the check went stale. It now reads `shared/clubs.js`. Two par 4 holes then needed three full shots and were shortened: Skerry Head 7 Tidewater 396 m to 388 m, Ember Gulch 7 Coyote Run 405 m to 389 m. Course lengths are now 2774 m and 2820 m. The validator also rejects a bunker laid over another bunker, water or the tee, and waste or out of bounds laid over the tee, the green or (out of bounds) a fairway.

2026-12-14 review: game. The range aims straight down the range by default (it aimed at the 50 m target, 11 degrees left). The HUD says "Aim at the pin" whenever the offset would print as 0. Putts show one decimal in the phone title. Sway and head move rows are left out when `metrics.estimated` says they were not measured. A keyboard seat is told "Press Enter for Ready.".

2026-12-14 review: server. `/api/diag` writes to `diag.log` inside `dataDir` (it wrote to the repo `data` folder whatever `dataDir` was) and rotates it at 5 MB. `/api/info` breaks a tie between sessions with connected hosts by the newer session.

2026-12-14 review: rendering. The ground is no longer one painted picture stretched over the hole. `render/surfacemap.js` (pure) turns the hole polygons into two distance maps of at most 1024 px, and the ground material in `render/ground.js` draws every surface from them, so edges are sharp at any distance. The mesh is still built from the terrain grids and the test still compares every vertex with `heightAt`. New private files in `render/`: `ground.js`, `surfacemap.js`, `sky.js`, `water.js`, `models.js`, `looks.js`. `holemap.js` lost `paintGroundTexture` and now only draws the HUD map. Green slopes are exaggerated in the lighting only (`aRelief`), never in the geometry. Things that are only drawn and cannot stop a ball: marram and reed clumps, lily pads, stakes, the tee sign and markers, range bays, and the landmarks, which are never placed inside a hole's bounds. Landmarks are fixed in the course frame of `Hole.routing`, so the same lighthouse or butte is seen from every hole. White stakes also mark the edge of the hole rectangle, which was out of bounds with nothing to show it. No course data has paths, so none are drawn.

