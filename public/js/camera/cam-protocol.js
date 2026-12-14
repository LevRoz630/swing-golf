// Camera phone protocol constants. Owner: camera-phone. Pure (Node and browser).
// Field-level definitions are in SPEC-NOTES.md, section "camera-phone part".
// These types are additions to MSG in shared/protocol.js, which is frozen.

export const CAM_MSG = Object.freeze({
  // camera -> server
  HELLO: 'cam_hello',     // v, code, cameraId, name, ua
  STATUS: 'cam_status',   // relayed to watchers as is, last one cached
  POSE: 'pose',           // seq, tSend, f: PoseFrame[] with t in server epoch ms. Relayed as is
  // server -> camera
  WELCOME: 'cam_welcome', // code, cameraId, name, watching, active
  // watcher (host page) -> server
  WATCH: 'cam_watch',     // v, code
  CTL: 'cam_ctl',         // watcher -> server: active. server -> camera: active, watching
  // server -> watcher
  STATE: 'cam_state',     // code, connected, cameraId, name, status
});

export const CAM_STORAGE = Object.freeze({
  CAMERA_ID: 'swinggolf.cameraId',
  LAST_CODE: 'swinggolf.cameraLastCode',
  VIEW: 'swinggolf.cameraView',
});

export const CAM_TIMING = Object.freeze({
  POSE_BATCH_MS: 50,       // the camera flushes pose frames this often (1 to 3 frames per batch)
  STATUS_MS: 1000,         // the camera sends cam_status this often
  STALE_MS: 4000,          // host: no message from the camera for this long means it is gone
  SYNC_BURST: 8,           // pings sent quickly after each connect to lock the clock offset
  SYNC_BURST_GAP_MS: 120,
  SYNC_WINDOW_MS: 30000,   // the offset comes from the fastest ping round trip in this window
  SYNC_MIN_SAMPLES: 3,
});

export const VIEW = Object.freeze({
  FACE_ON: 'face_on',              // camera in front of the player, like the laptop webcam
  DOWN_THE_LINE: 'down_the_line',  // camera behind the player, looking at the target
});

export const CAM_PAGE = '/camera.html';
