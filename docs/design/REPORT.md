# Swing Golf visual identity

Branch `design/visual-identity`. Host page, phone page and camera page.

## Direction

The game now looks like the printed and painted things around a golf course, not like a dashboard.

- **Type.** Barlow Condensed (500, 600, 700) for every number, label, prompt and button. It is a highway sign face, so it reads like course signage and a leaderboard, and its narrow figures let a 4.6 rem carry number fit a 21 rem panel. Libre Caslon Text (400, italic, 700) for names only: the wordmark, players, courses, holes, the scorecard title. Both are OFL, vendored as latin woff2 in `public/vendor/fonts/` with their licence files. No CDN.
- **Colour.** Painted board green `#0f2a1d`, card stock `#f4eedc`, ink `#16211a`. Two signal colours, each with one meaning: leaderboard yellow `#f5c829` means "you are up" (active player, Swing now, the safety rule), pin flag red `#c2311b` means under par or a fault. No gradients, no blur, no glow.
- **Shape.** Two objects. A *board* is flat green with square corners and a thin cream keyline set in from the edge (tee sign, turn board, prompts). A *sheet* is paper with ink rules and a hard offset shadow (join ticket, numbers, history, scorecard). Corners are square or nearly so. Structure comes from rules and bands, not boxes.
- **Players.** The seat colours still come from the game (`#ff9a3c`, `#5cc8ff`, the same as the ball and trail in the 3D scene). They are no longer text or border colours. They appear only as small solid tee markers beside a name.
- **Tone.** Plain short sentences, sentence case, labels in small spaced capitals. No emoji, no pills, no centred hero.

## What changed

| Screen | Before | After |
|---|---|---|
| Lobby | Three equal dark cards and four mode cards. Join text in six centred lines. | A paper join ticket on the left with a large QR code and three numbered steps, a tear line, then the code in boxes and the typed address. Players are a two-row tee sheet. Courses are a table (holes, par, metres) like the course list on a club card. |
| Camera card | Text only. | Picture box (video or canvas), text, and a second smaller QR code `#cam-qr` labelled "Camera phone (optional)" with `d.camLine` next to it. Both hide when `d.camUrl` is empty. |
| Calibration | Rounded boxes. | Paper panel, three joined cells with large figures. |
| Hole sign | Dark card. At 1366 px it overlapped the range history. | Tee sign: cream plate with the hole number, par and length beside it. The sign and the history now stack in one column, so they cannot overlap. |
| Players in play | Coloured outline for the active player. | Leaderboard strips. The active strip is yellow. |
| Shot numbers | 16 rows, all the same size. | Carry at 4.6 rem, then Total, Head speed, Face to path and Offline at 1.9 rem, then the rest as ruled detail rows in two columns. Units are set small beside the figure. The headline numbers are not repeated in the detail rows. |
| Range history | Offline column ran off the card at 1366 px. | Ledger sheet sized to its content. Newest row is larger, the Carry column is tinted. |
| Flight read-out | Top centre text. | Bottom centre board, distance in yellow. |
| Prompts | Same dark box with a coloured border. | Soft: green board. Armed: yellow lettering. Swing now: yellow board, ink text. Fault: red board. Hole title: paper sign in Caslon. |
| Scorecard | Coloured numbers in a borderless table. | Gridded card with an ink header band and a tinted par row. Circle is under par, double circle is two under, square is over, double square is two or more over. Red pennant marks the leader. A key line explains the marks. |
| Phone | Dark, orange button, safety line on two screens only. | Paper and ink for bright rooms. The safety line is a yellow strip under the connection bar on every screen, including while armed. Ready is a full-width green board at the bottom, 21 to 30 percent of the screen height. Aim arrows are drawn in CSS, not emoji-capable characters. While armed the lower screen turns green with a border in the player's colour. |
| Camera page | Dark default. | Same tokens and fonts. Styles only. |

Code: `public/index.html`, `public/phone.html`, `public/camera.html` (style block and theme colour only), `public/css/host.css`, `public/css/phone.css`, `public/js/game/ui.js`, `public/js/phone/phone-main.js` (two lines of render code), `public/vendor/fonts/`.

Behaviour notes in `ui.js`:
- `setLobby` reads `d.camUrl` and `d.camLine`. `setCamera` accepts a `<canvas>` as well as a `<video>`.
- Markup is written only when it changed. Before, the seat and course buttons were rebuilt on every lobby update, and a click was lost if the rebuild fell between press and release.
- The range and course flight read-out, the turn board and the compact numbers now share the bottom stack, so they cannot cover each other.

No game logic, 3D scene, server or protocol file was touched. No element id used by other code was removed.

## Screenshots

`before/` and `after/` hold the same 29 screens, host at 1920x1080 and 1366x768, phone at 375x667 and 412x915 (device scale 2). File names match between the two folders.

| | Before | After |
|---|---|---|
| Lobby | ![](before/02-host-lobby-two-players-1366.png) | ![](after/02-host-lobby-two-players-1366.png) |
| Range numbers | ![](before/07-host-range-numbers-1366.png) | ![](after/07-host-range-numbers-1366.png) |
| Course turn | ![](before/11-host-course-turn-1366.png) | ![](after/11-host-course-turn-1366.png) |
| Course numbers | ![](before/13-host-course-numbers-1366.png) | ![](after/13-host-course-numbers-1366.png) |
| Scorecard | ![](before/17-host-scorecard-final-1366.png) | ![](after/17-host-scorecard-final-1366.png) |
| Phone turn | ![](before/24-phone-turn-375.png) | ![](after/24-phone-turn-375.png) |
| Phone armed | ![](before/26-phone-armed-375.png) | ![](after/26-phone-armed-375.png) |

## Verified, and how

- `npm test`: 119 pass, 0 fail.
- `docs/design/shots.mjs` (run from a folder under `/tmp` with `playwright-core`) starts the real server, joins two simulated phones through `tools/fake-phone.mjs`, plays swing fixtures, and photographs the host page. It then opens the real phone page in a mobile context as seat 1. Lobby, calibration, range turn, armed, flight, numbers, history, course title, turn, flight, numbers and detail are the live game. I looked at every image at both sizes.
- A second pass fed `ui.js` worst-case sample data over the live page: a 16 character name, a reconnecting seat, long sensor and camera sentences, the camera phone QR code, six history rows, flags, body numbers with the replay inset, all prompt kinds, both banner kinds. Checked at 1366x768, 1920x950 and 1280x800. Nothing is cut off or overlapping.
- No em dash in any changed file. The phone page still loads under the 80 KB limit in the test (fonts are separate cached files, about 22 KB each).

## Unverified

- **Scorecard, banners and body numbers in the screenshots use sample data.** They are drawn by the real `ui.js` over the live page, but a full hole was not played to reach them. The data shape was copied from `game.js`.
- **`camUrl` and `camLine`** were exercised with sample values only. The other branch wires the real data.
- **No real phone, no real laptop at 3 m.** Sizes were judged from screenshots. Headless Chromium on Linux only: Safari and iOS font rendering, safe areas and the motion sheet on an iPhone are untested.
- **Camera picture box** was seen with a canvas only. This server has no camera, so the live `<video>` path was not seen.
- **Camera page** was checked on its setup screen only. Its running screen needs a camera.
- While armed, the connection bar is now visible and tappable (it was covered before). A tap there only asks for the wake lock and checks the link. Not tested mid-swing on a real phone.
- The first screenshot attempt used port 8451 while another process was already listening there, so for about half a minute simulated phones joined that server. Those shots were discarded and everything was redone on port 8457.
