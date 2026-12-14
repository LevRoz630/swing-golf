# Swing Golf

Two players, one room. The laptop is the screen. Each player swings their own phone like a club, and the phone's motion sensors decide the shot. The laptop webcam records the body and replays the swing on a 3D figure.

There is a driving range and three 9-hole courses: Skerry Head Links (seaside), Alderwick Park (woodland) and Ember Gulch (desert canyon).

## Start

```
cd ~/Documents/GitHub_Clones/swing-golf
./play.sh
```

This starts the server and opens `https://localhost:8443/` in the browser. The first run makes a self-signed certificate in `certs/`, so the browser shows a warning once. Choose Advanced, then continue. Allow the camera when asked.

To start only the server, run `npm start` and open `https://localhost:8443/` yourself. Needs Node 22. No internet is needed.

## Phones join

1. Put both phones on the same Wi-Fi as the laptop.
2. Scan the QR code on the laptop, or type the address shown under it.
3. The phone warns about the certificate. Choose Advanced, then continue (Safari: Show Details, then visit this website).
4. Type a name and tap Start. On an iPhone, allow Motion and Orientation access when asked.

A phone keeps its seat. If it drops off Wi-Fi, reloads or locks its screen, it comes back as the same player in the same seat. Only "Free seat" or "New join code" on the laptop frees a seat.

## Hold and swing

- Use a wrist strap or put the phone in a sock before you swing.
- Hold the phone between your palms with the top edge pointing at the ground, like a club grip. The screen can face either way.
- On your turn, set the club and aim on the phone, then tap Ready. The other player can also use the arrow keys on the laptop.
- Take your grip and hold still for half a second. The phone buzzes and the laptop says "Swing when ready."
- Swing. Speed, face angle, swing path and tempo come from the swing. Left handers need no setting.
- For a putt, make a small pendulum stroke. A longer, faster stroke rolls farther.
- Esc on the laptop cancels a Ready.

Stand 2.5 to 3 m from the laptop, facing the screen, with your whole body in view. The body replay and the hip and shoulder turn numbers come from the webcam. The game works without a camera, but with no figure and no body numbers.

## Calibration

In the lobby press Calibrate for a seat, then make three normal full swings. The fastest of the three then counts as a 40 m/s driver, and every club scales from it. Easing off in calibration does not buy distance: head speed stops at 1.35 times the club's normal speed (54 m/s for the driver, about 120 mph). Without calibration the default scale is used, and most people will read slow. The result is stored on the phone.

## Keyboard test mode

Open `https://localhost:8443/?debug=1` to play with no phones and no camera. Enter is Ready, hold Space to swing, arrows set aim and club, F plays a recorded swing fixture, and `[` `]` `;` `'` change face and path.

## Checks

```
npm test                              all unit tests
node scripts/check-reconnect.mjs      phone identity: drop, reload, lock, restart
node tools/physics-check.mjs          ball flight against published numbers
node tools/swing-check.mjs            swing fixtures
node public/js/course/check.mjs       all 27 holes and the range
```

## First check with a real phone

Do this once on one Android phone and one iPhone before trusting any swing number. Browsers disagree with the written standard about which gyroscope axis is which. The game follows what the Chrome and Safari source code does, but no real phone has confirmed it yet.

1. Join, press Ready on the range, and hold the phone in the grip.
2. Turn the phone about its long axis only, like turning a door knob. The swing should not start and the laptop should say "Hold still to address." or stay on "Swing when ready."
3. Make a slow, square practice swing. Path should read near 0. A path stuck at 20 means the axes are still wrong.

## Known limits

- It has been tested with simulated phones and synthetic swings only. No real phone and no real webcam has been through it yet, so the swing thresholds and the body numbers are untuned.
- The address test allows a hand shake of about 4 degrees per second for a putt and 7 for a full swing. Whether real hands stay under that is not measured yet.
- A very fast, short swing can keep the gyroscope on its limit for most of the downswing. The game then plays the shot straight at a low speed estimate and says so.
- A phone has no club head on it. Speed is read from how fast the phone turns, so calibrate first. Many phone gyroscopes stop at 2000 degrees per second. A very fast swing hits that limit and the speed becomes an estimate. The shot panel says so.
- Attack angle is worked out from the swing path, not measured on its own.
- Hip and shoulder turn from one face-on camera are rough. The panel says "Low confidence" when tracking is poor.
- If the laptop changes Wi-Fi network, its address changes. Phones must scan the new code and accept the certificate again. A phone can take its old seat back with "Take this seat".
- Reloading the laptop page in the middle of a round keeps the seats but ends the round.
- Some iPhones refuse the live connection to a self-signed certificate. The phone then switches to a slower fallback by itself. This is untested on a real iPhone.
- A spare phone as the body camera (`/camera.html`) is written and the server relays it, but the laptop page does not use it yet.
