# Swing Golf: courses and consistency review

Branch `review/courses-and-consistency`. All work is committed on the branch. **It is not on GitHub: the push was refused** (see "Not done").

## Short version

- **Part 1.** 16 mistakes fixed (one of them only partly), 12 left open with the reason, and the camera phone is wired into the host page and checked end to end with a simulated camera.
- **Part 2.** The three courses and the range are redrawn. The ground mesh is still built from the same `heightAt` grid as physics (the test still compares every vertex).
- **Layouts.** Two holes were shortened because Part 1 found them out of reach: Skerry Head 7 (396 to 388 m) and Ember Gulch 7 (405 to 389 m). No other layout changed. Skerry Head 7 is still too long for a par 4 into its wind; that needs a design decision.
- **Physics.** One result changed: a topped full shot no longer rolls like a putt.
- **Cost.** Scene draw calls went from 18 to 28 a frame to 21 to 36. Triangles a frame went from at most 154 000 to at most 159 000 (table below).
- **Not measured.** Frame rate. This server has no graphics chip, so everything was rendered in software.

## Part 1: findings

### Fixed

| # | Finding | Where | How it was confirmed |
|---|---|---|---|
| 1 | A full shot leaving at under 0.5 degrees was put in the putt roll model at full ball speed. A topped driver on a 5 percent downslope ran 2106 m. | `physics/flight.js` | Ran it before and after. New test: now under 200 m and shorter than a good drive. |
| 2 | The course check assumed a 220 m drive and a 200 m 3 wood. The clubs were retuned to 203 m and 189 m and the check was never updated, so it passed holes it should not. | `course/validate.js` | With the real club numbers the check failed two holes. It now reads `shared/clubs.js`. |
| 3 | Skerry Head 7 (par 4, 396 m) and Ember Gulch 7 (par 4, 405 m) needed three full shots even on flat, calm ground. | `courses/links.js`, `courses/canyon.js` | Shortened to 388 m and 389 m, the least that passes the check. **Only partly fixed:** see "Left open" 1. |
| 4 | The range aimed at the 50 m target by default, 11 degrees left of the middle, so a driver headed for the left edge. | `game/game.js` | Now straight down the range. Test added. |
| 5 | The HUD could read "Aim 0° of the pin". | `game/stroke.js` | Says "Aim at the pin" whenever the offset prints as 0. Test added. |
| 6 | The phone title after a putt was rounded to whole metres ("0 m" for a 0.4 m putt, "Carry 0 m" on the range). | `game/stroke.js`, `game/game.js` | One decimal for putts, "Rolled" on the range. |
| 7 | Sway and head move were shown as "0 cm" when they had not been measured. | `game/format.js` | Rows are left out when `metrics.estimated` says so. Test added. |
| 8 | A keyboard player was told "Press Ready on your phone." | `game/stroke.js`, `game/game.js` | Now "Press Enter for Ready." Test added, seen in the in-game screenshots. |
| 9 | Out of bounds at the edge of the hole rectangle had nothing to show it. Only the one drawn out of bounds area (Skerry Head 9) had stakes. | `render/scenery.js` | White stakes along the edge, except in the sea. |
| 10 | The dry washes of Ember Gulch are penalty areas but looked like plain sand. | `render/scenery.js`, `render/holemap.js` | Red stakes on every pond, stream and wash. The HUD map outlines a wash in red. |
| 11 | `/api/diag` wrote to the repo `data` folder whatever `dataDir` was, with no size limit. | `server/server.js` | Writes inside `dataDir`, rotates at 5 MB. Test added. |
| 12 | `/api/info` could name an older session when two hosts were connected. This made one server test fail under load. | `server/server.js`, `server/sessions.js` | A tie goes to the newer session. The server tests passed 3 times with 8 busy processes. |
| 13 | A physics test failed on a loaded machine (30 ms per shot limit, about 5 ms normally). | `tests/physics.test.mjs` | Limit widened to 150 ms. |
| 14 | README was wrong in five places: the "Swing when ready." prompt (it is "Swing now. Back, then through."), the address thresholds (4 and 7 degrees a second, really 6 and 17), "No internet is needed" (the first run installs a package), the camera phone listed as unused, and a start path from one person's laptop. | `README.md` | Rewritten. Every command in it was run. |
| 15 | Two notes in `SPEC-NOTES.md` contradict the code: "no state is sent while armed" and "the scale clamp stays 0.5 to 2.0" (the code and tests use 5.0). | `SPEC-NOTES.md` | Corrections appended. The code is kept in both cases. |
| 16 | The camera phone was never wired into the host page. | `game/main.js`, `game/game.js` | See the next section. |

### Camera phone wiring

Done as `SPEC-NOTES.md` parts 2 and 3 ask.

- `main.js` wraps the capture with `withCameraPhone`.
- `game.js` keeps nothing from boot. It reads `capture.origin`, `capture.status` and `capture.phone` on every lobby draw and at every swing, and listens to `capture.onSourceChange`.
- `ui.setCamera` gets `capture.previewEl` while `capture.origin === 'phone'`.
- `ui.setLobby` gets `camUrl` and `camLine`.
- The body clip was already taken 0.2 s after the swing, so the third point needed no change.

One thing the notes did not mention: the wrapper has no `framing()`, so the lobby would have lost the "Step back. Your feet are out of view." line for the laptop webcam. `main.js` passes it through.

Checked three ways:

- `node scripts/check-camera-relay.mjs`: pass.
- A unit test with a fake capture: the lobby payload follows the phone joining, changing frame rate and dropping.
- `docs/courses-review/check-camera-wiring.mjs`: the real server, the real host page in headless Chromium, and a simulated camera client built on the camera page's own link module. 17 of 17 checks pass, also on a loaded machine. It covers the preview canvas appearing and disappearing, the setup line, the framing line, and a swing whose body replay comes from the phone's frames.

Until the design branch draws `camUrl` and `camLine`, the lobby shows no second QR code. The camera page has its own code box, so `https://<laptop>:8443/camera.html` works today.

### Checked and found sound

- **Hazards a ball can get stuck in.** None. From 16 spots in each of the 90 bunkers (1440 spots), a lob or sand wedge gets out from every one. From 15 of those spots the ball only gets out sideways, not toward the pin.
- **Water drops and out of bounds.** In 6500 sprayed shots over all 27 holes, no drop was on water or out of bounds, every out of bounds replayed from the start, and nothing ended with a bad number.
- **Putts.** None of about 3500 putts ran over 30 s.
- **Overlaps.** No bunker lies over another bunker, water or a tee. The validator now rejects these.
- **Wind.** Each hole's wind is the one course wind turned into the hole's frame, and all sit in the ranges of the spec. The flag and the HUD arrow point the way the air moves.
- **The rest.** Rules, scoring words, club distances, left and right signs, units and the two mandated sentences were checked by a separate read-only pass and are consistent.

### Left open

| # | Finding | Why it is left |
|---|---|---|
| 1 | The reach check is for flat, calm ground. Played with the real physics in each hole's own wind and slope (`audit-play.mjs`), a square reference drive and 3 wood still stop short on three par 4 holes: Skerry Head 7 by about 80 m (into its 8 m/s wind, second shot from the rough), Alderwick 5 by about 20 m (393 m, 7 m uphill, right at the flat limit of 392 m) and Ember Gulch 7 by about 13 m. | Head speed can go to 1.35 times the calibrated swing, so a harder swing reaches the two shorter gaps. Skerry Head 7 does not play as a par 4 into that wind. Fixing it properly means a much shorter hole, a par 5, or less wind, and that is a design decision, not a correction. I made the smallest change the check called for and stopped there. |
| 2 | The suggested club is picked by carry alone. On firm or downhill holes it runs long (Ember Gulch 3: 3 wood for 166 m, 14 m downhill, finishes 36 m past the pin). | This is what the spec asks for ("the shortest club that reaches"). The HUD shows the height difference. |
| 3 | A ball hit into the sea beyond the hole rectangle is ruled out of bounds, not water. | Same one stroke penalty. It needs a shot over 100 m offline. |
| 4 | Ember Gulch has one prevailing wind, so walled holes like The Slot get a crosswind a real canyon would block. | Inside the range of the spec. Changing it would change physics results for a matter of taste. |
| 5 | The calibration scale clamp is 5.0 in code and 2.0 in `SPEC.md`. | The code and its test agree, and a gentle indoor swing needs more than 2.0. Noted in `SPEC-NOTES.md`. |
| 6 | `SPEC.md` allows par 4 holes up to 410 m, past the 392 m the reference player reaches. Its club table in section 11 is also out of date. | `SPEC.md` is frozen. The validator now enforces the real reach. |
| 7 | An oak (Alderwick 7) and a boulder (Ember Gulch 7) stand in the fairway at driver distance. | They are placed on purpose in the hole data. |
| 8 | No course has paths in its data, so none are drawn. | Adding them would be a layout change. |
| 9 | Normal play still posts swing diagnostics to the server. | Useful for the first tuning with real phones. Now bounded and documented. |
| 10 | Other server tests use real timers of 100 to 600 ms and could fail on a very loaded machine. | They did not fail in any of my runs. |
| 11 | The lines sent to the phone while armed are never visible. | Not my files. See below. |
| 12 | The second QR code for the camera phone is not drawn. | Not my files. See below. |

### For the design branch

1. **`ui.js` `setLobby`**: draw `d.camUrl` as a second, smaller QR labelled "Camera phone (optional)" and show `d.camLine` next to it. Both are in the payload now. `camUrl` is empty when there is no session.
2. **Phone armed panel**: `phone-main.js` (about lines 384 to 390) and `phone.css` line 147 show only the title, so the lines the host sends while armed are hidden. After a failed read the player sees "Not read. Try again" but never "Hold still until it says Swing now."
3. **`ui.js` line 152**: the turn card labels the height difference to the pin "Slope" ("10 cm uphill", "21 m downhill"). It is a height, not a slope.
4. **`host.css`**: in keyboard test mode at 1280 x 720 the debug panel lies over the third course button (Ember Gulch) and takes its clicks.
5. **`ui.setCamera`** sets `muted` and `playsInline` on whatever it is given. It is now sometimes a canvas. Harmless.
6. The HUD map (`render/holemap.js`, mine) now outlines dry washes in red.

## Part 2: how the courses look

Before and after of every hole, tee view and green view: `docs/courses-review/before/` and `docs/courses-review/after/` (56 pictures each, plus `stats.json`). Nine to a sheet in `docs/courses-review/sheets/`. Through the real game with the HUD: `docs/courses-review/ingame/`.

The "before" pictures of Skerry Head 7 and Ember Gulch 7 show the old, longer layout.

| | Before | After |
|---|---|---|
| Links, tees | ![](sheets/before/links-tee.jpg) | ![](sheets/after/links-tee.jpg) |
| Links, greens | ![](sheets/before/links-green.jpg) | ![](sheets/after/links-green.jpg) |
| Parkland, tees | ![](sheets/before/parkland-tee.jpg) | ![](sheets/after/parkland-tee.jpg) |
| Parkland, greens | ![](sheets/before/parkland-green.jpg) | ![](sheets/after/parkland-green.jpg) |
| Canyon, tees | ![](sheets/before/canyon-tee.jpg) | ![](sheets/after/canyon-tee.jpg) |
| Canyon, greens | ![](sheets/before/canyon-green.jpg) | ![](sheets/after/canyon-green.jpg) |
| Range | ![](before/range-tee.jpg) | ![](after/range-tee.jpg) |

In the game:

![](ingame/canyon-1-flyover.jpg)
![](ingame/links-5-putt.jpg)
![](ingame/parkland-3-flight.jpg)

### What changed

**Ground.** The old ground was one painted picture of at most 1024 px stretched over a hole up to 630 m long, so every edge was a blur. Now `render/surfacemap.js` turns the hole's polygons into two small distance maps, and the ground shader draws each surface from them. Edges are sharp at any distance and agree with `surfaceAt` (tested on every hole).

- Rough in two tones with grain close up.
- A first cut round every fairway, and mowing bands on fairways, tees and greens.
- A fringe collar round each green.
- Greens lit with their slope exaggerated (lighting only, not geometry) and tinted lighter on high ground, so the break can be seen.
- Bunkers with raked sand, a dark lip and a shaded hollow. The links pot bunkers have stacked-turf faces.
- Waste sand with ripples and flecks, and a cracked, stony bed in the dry washes.
- Soft shade baked under every tree and rock, and cloud shadows that drift with the wind.

**Each course.**

| | Skerry Head Links | Alderwick Park | Ember Gulch |
|---|---|---|---|
| Light and sky | Low sun, streaked overcast, sea haze | High sun, blue sky, small cumulus | Late sun, warm dust haze, thin cirrus |
| Ground | Pale fescue rough, firm fairways with dry patches, sand on steep dune faces | Lush dark rough, strongly striped fairways | Desert floor with pebbles and sand drifts, bright green fairway ribbons |
| Setting | Sea with moving swell, foam on the beach and whitecaps, sea stacks, a lighthouse, dunes with marram grass | Woodland all round, ponds and a lake with reeds and lily pads, a clubhouse and a church | Layered rock walls in steps, buttes on the skyline, an arch, hoodoos |
| Plants | Gorse in flower, wind-bent scrub that leans with the wind | Oak, beech, birch, pine, orchard trees in blossom | Cactus, mesquite, sage, dry grass |
| Flag and tee markers | Yellow flag, white stones | Red flag, blue blocks | White flag, red rocks |

The landmarks are fixed on the course plan, so the same lighthouse is seen from every links hole. They are never placed inside a hole's bounds, because nothing there could stop a ball.

**Tee, pin and range.** Every tee has shaped markers and a sign with the hole number, par and length. The pin has a thinner pole with a knob, a livelier flag and a cup with a white rim. The range has hitting mats, bay dividers, ball baskets, a white arc every 50 m and its own clubhouse.

**Assets.** Nothing was downloaded. Every model, texture and shader is made in code.

### Cost

Counted in the screenshot run from `renderer.info`, at the tee view and the green view of every hole. Triangles a frame include the shadow pass. Each cell is lowest, average, highest.

| | Draw calls before | Draw calls after | Triangles a frame before | Triangles a frame after | Scene triangles before | Scene triangles after |
|---|---|---|---|---|---|---|
| Links | 18, 20, 25 | 21, 24, 27 | 33k, 62k, 88k | 50k, 80k, 107k | 29k, 57k, 82k | 47k, 75k, 100k |
| Parkland | 18, 21, 24 | 25, 30, 34 | 70k, 103k, 154k | 113k, 125k, 159k | 57k, 84k, 131k | 97k, 104k, 137k |
| Canyon | 22, 24, 28 | 25, 30, 36 | 60k, 99k, 136k | 75k, 109k, 139k | 46k, 81k, 116k | 66k, 95k, 124k |
| Range | 46, 47, 47 | 33, 34, 34 | 58k, 58k, 58k | 69k, 69k, 70k | 52k | 67k |

- The spec limit of 150 000 scene triangles a hole is kept and tested. The heaviest hole (Alderwick 8) went from 131k to 137k.
- The scenery round the ground mesh is capped at about 30 000 triangles on a long hole. A short hole may use more, up to 100 000 in all. This is why the short holes grew the most.
- Textures went from 3 or 4 to 6 a hole, none over 1024 px: two distance maps, one shared 128 px noise picture, the shadow map and the sign.
- No post-processing. One light and one shadow map as before. Trees, rocks, bushes and grasses are instanced, one draw call per kind. Scenery outside the hole casts no shadow.
- The ground shader reads about 10 texture samples a pixel, the water 7, the sky 5. Loading a hole takes 25 to 310 ms in the software renderer here (before: 20 to 340 ms).

Per-hole numbers are in `before/stats.json` and `after/stats.json`.

## What was verified, and how

| What | How | Result |
|---|---|---|
| Unit tests | `npm test` | 124 pass (119 before, 5 new) |
| Course data | `node public/js/course/check.mjs` | All courses pass |
| Ball flight | `node tools/physics-check.mjs` | 52 pass, 0 fail |
| Swing fixtures | `node tools/swing-check.mjs` | All 14 pass |
| Phone identity | `node scripts/check-reconnect.mjs --quick` | 28 pass |
| Camera relay | `node scripts/check-camera-relay.mjs` | Pass |
| Camera phone in the host page | `docs/courses-review/check-camera-wiring.mjs` | 17 of 17 |
| Hazards, drops, putts | `docs/courses-review/audit-hazards.mjs`, `audit-bunkers.mjs`, rerun on the final code | No stuck ball, no bad drop |
| Par against length in real conditions | `docs/courses-review/audit-play.mjs` | Three par 4 holes still play long ("Left open" 1) |
| Ground mesh equals physics ground | Existing test, every vertex of every hole | Pass |
| Drawn surfaces equal physics surfaces | New test, every hole | Under 0.5 percent of sample points differ, all within one map pixel of an edge |
| Every hole renders | `docs/courses-review/shoot.mjs`, 56 views | No shader or page errors |
| The game still plays | `docs/courses-review/shoot-ingame.mjs`: flyover, address, swing, flight, landing, putt view with the slope grid, on all three courses and the range | No page errors |

I looked at every one of the 56 after pictures on the sheets and at the in-game pictures.

## Not verified

- **Frame rate.** Not measurable here. The counts above are the only evidence. The shaders are plain WebGL2 with a handful of texture reads, but no real integrated graphics chip has run them.
- **A real graphics driver.** Everything was rendered by SwiftShader. Colours and shader compilation on a real laptop are untested.
- **Real phones and cameras.** As before: simulated phones, synthetic swings and a simulated camera phone only.
- **Animation.** Water, flags, clouds and cloud shadows move with the wind. I checked still frames, not motion.

## Not done

- **Push.** `git push` to `LevRoz630/swing-golf` is refused with 403 for the token on this server, and the SSH key is not authorised either. The token can read the repo but not write to it. The branch is complete in the local clone at `/opt/workspace/worktrees/swing-golf-courses`. Once a token with write access is in place, `git push -u origin review/courses-and-consistency` is all that is needed.
