// Camera phone relay. Owner: camera-phone. Pure logic, no sockets, like sessions.js.
// The server calls relay.handle(conn, msg) for every parsed message before its own
// dispatch, and relay.onClose(conn) when a connection ends. conn is the Connection
// object of SPEC.md 4.5: conn.send(msgObject) and conn.close(code).
//
// One camera per session (the newest wins). Any number of watchers (the host page adapter).
// A camera is not a seat: it never takes or frees one.

import { TIMING, CLOSE, ERROR, PROTOCOL_VERSION } from '../public/js/shared/protocol.js';
import { CAM_MSG } from '../public/js/camera/cam-protocol.js';

export function createCameraRelay({
  hasSession = () => true,          // (code) => boolean
  now = Date.now,
  offlineMs = TIMING.SEAT_OFFLINE_MS,
  deadMs = TIMING.SOCKET_DEAD_MS,
  tickMs = 1000,
} = {}) {
  const rooms = new Map();   // code -> { camera: { conn, cameraId, name, connected, lastSeen, status } | null, watchers: Set<conn>, active: boolean }
  const roles = new Map();   // conn -> { role: 'camera' | 'watcher', code }

  const room = (code) => {
    if (!rooms.has(code)) rooms.set(code, { camera: null, watchers: new Set(), active: true });
    return rooms.get(code);
  };
  const safeSend = (conn, msg) => { try { conn.send(msg); } catch { /* socket is going away */ } };
  const stateMsg = (code, r) => ({
    type: CAM_MSG.STATE, code,
    connected: !!(r.camera && r.camera.connected),
    cameraId: r.camera ? r.camera.cameraId : null,
    name: r.camera ? r.camera.name : '',
    status: r.camera ? r.camera.status : null,
  });
  const tellWatchers = (code, r, msg) => { for (const w of r.watchers) safeSend(w, msg); };
  const tellCamera = (r) => {
    if (r.camera && r.camera.conn) {
      safeSend(r.camera.conn, { type: CAM_MSG.CTL, active: r.active, watching: r.watchers.size > 0 });
    }
  };

  function touch(conn) {
    const role = roles.get(conn);
    if (!role || role.role !== 'camera') return;
    const r = rooms.get(role.code);
    if (!r || !r.camera || r.camera.conn !== conn) return;
    r.camera.lastSeen = now();
    if (!r.camera.connected) {
      r.camera.connected = true;
      tellWatchers(role.code, r, stateMsg(role.code, r));
    }
  }

  function leave(conn) {
    const role = roles.get(conn);
    if (!role) return;
    roles.delete(conn);
    const r = rooms.get(role.code);
    if (!r) return;
    if (role.role === 'watcher') {
      r.watchers.delete(conn);
      tellCamera(r);
    } else if (r.camera && r.camera.conn === conn) {
      r.camera.conn = null;
      r.camera.connected = false;
      tellWatchers(role.code, r, stateMsg(role.code, r));
    }
  }

  function handle(conn, msg) {
    if (!msg || typeof msg.type !== 'string') return false;
    const role = roles.get(conn);
    switch (msg.type) {
      case CAM_MSG.HELLO: {
        const code = String(msg.code || '').toUpperCase();
        if (msg.v !== PROTOCOL_VERSION) {
          safeSend(conn, { type: 'error', code: ERROR.VERSION, message: 'Reload the camera page.' });
          return true;
        }
        if (typeof msg.cameraId !== 'string' || !msg.cameraId) {
          safeSend(conn, { type: 'error', code: ERROR.BAD_MESSAGE, message: 'cam_hello needs cameraId.' });
          return true;
        }
        if (!hasSession(code)) {
          safeSend(conn, { type: 'error', code: ERROR.NO_SESSION, message: 'No game with this code.' });
          return true;
        }
        leave(conn);
        const r = room(code);
        const old = r.camera && r.camera.conn;
        if (old && old !== conn) {
          roles.delete(old);
          try { old.close(CLOSE.REPLACED); } catch { /* already closed */ }
        }
        r.camera = {
          conn, cameraId: msg.cameraId, name: String(msg.name || 'Camera').slice(0, 24),
          connected: true, lastSeen: now(),
          status: r.camera && r.camera.cameraId === msg.cameraId ? r.camera.status : null,
        };
        roles.set(conn, { role: 'camera', code });
        safeSend(conn, {
          type: CAM_MSG.WELCOME, code, cameraId: r.camera.cameraId, name: r.camera.name,
          watching: r.watchers.size > 0, active: r.active,
        });
        tellWatchers(code, r, stateMsg(code, r));
        return true;
      }
      case CAM_MSG.WATCH: {
        const code = String(msg.code || '').toUpperCase();
        if (!hasSession(code)) {
          safeSend(conn, { type: 'error', code: ERROR.NO_SESSION, message: 'No game with this code.' });
          return true;
        }
        leave(conn);
        const r = room(code);
        r.watchers.add(conn);
        roles.set(conn, { role: 'watcher', code });
        safeSend(conn, stateMsg(code, r));
        tellCamera(r);
        return true;
      }
      case 'ping':
        if (!role) return false;          // not ours: the server's own ping handler answers
        touch(conn);
        safeSend(conn, { type: 'pong', t: msg.t, serverT: now() });
        return true;
      case CAM_MSG.POSE:
      case CAM_MSG.STATUS: {
        if (!role || role.role !== 'camera') {
          safeSend(conn, { type: 'error', code: ERROR.BAD_MESSAGE, message: 'Send cam_hello first.' });
          return true;
        }
        touch(conn);
        const r = rooms.get(role.code);
        if (msg.type === CAM_MSG.STATUS) r.camera.status = msg;
        tellWatchers(role.code, r, msg);   // relayed as is, time stamps untouched
        return true;
      }
      case CAM_MSG.CTL: {
        if (!role || role.role !== 'watcher') {
          safeSend(conn, { type: 'error', code: ERROR.BAD_MESSAGE, message: 'Send cam_watch first.' });
          return true;
        }
        const r = rooms.get(role.code);
        r.active = msg.active !== false;
        tellCamera(r);
        return true;
      }
      default:
        return false;
    }
  }

  const timer = setInterval(() => {
    const t = now();
    for (const [code, r] of rooms) {
      const cam = r.camera;
      if (!cam || !cam.conn) continue;
      const silent = t - cam.lastSeen;
      if (silent > deadMs) {
        const conn = cam.conn;
        leave(conn);
        try { conn.close(CLOSE.TIMEOUT); } catch { /* already closed */ }
      } else if (silent > offlineMs && cam.connected) {
        cam.connected = false;
        tellWatchers(code, r, stateMsg(code, r));
      }
    }
  }, tickMs);
  if (timer.unref) timer.unref();

  return {
    handle,
    onClose: leave,
    // Call from new_session so the camera follows the host to the new code.
    moveSession(oldCode, newCode) {
      const r = rooms.get(oldCode);
      if (!r) return;
      rooms.delete(oldCode);
      rooms.set(newCode, r);
      for (const role of roles.values()) if (role.code === oldCode) role.code = newCode;
      if (r.camera && r.camera.conn) {
        safeSend(r.camera.conn, {
          type: CAM_MSG.WELCOME, code: newCode, cameraId: r.camera.cameraId, name: r.camera.name,
          watching: r.watchers.size > 0, active: r.active,
        });
      }
      tellWatchers(newCode, r, stateMsg(newCode, r));
    },
    cameraFor(code) {
      const r = rooms.get(code);
      return r && r.camera
        ? { cameraId: r.camera.cameraId, name: r.camera.name, connected: r.camera.connected, status: r.camera.status }
        : null;
    },
    close() { clearInterval(timer); },
  };
}
