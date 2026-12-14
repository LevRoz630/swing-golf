// Owner: server-phone. Private helper: which IPv4 addresses can a phone reach this laptop on.

import os from 'node:os';
import dgram from 'node:dgram';

const VIRTUAL = /^(docker|br-|veth|virbr|tailscale|tun|tap|wg|zt|vmnet|vboxnet|lxc|lxd|podman|cni)/i;

export function lanInterfaces() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (a.address.startsWith('169.254.')) continue;
      out.push({ name, address: a.address, virtual: VIRTUAL.test(name) });
    }
  }
  return out;
}

// The address of the interface that carries the default route. Sends nothing:
// connecting a UDP socket only asks the kernel which source address it would use.
export function defaultRouteIp(timeoutMs = 300) {
  return new Promise((resolve) => {
    let done = false;
    const sock = dgram.createSocket('udp4');
    const finish = (ip) => {
      if (done) return;
      done = true;
      try { sock.close(); } catch { /* already closed */ }
      resolve(ip);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    sock.on('error', () => { clearTimeout(timer); finish(null); });
    try {
      sock.connect(9, '192.0.2.1', () => {
        clearTimeout(timer);
        let ip = null;
        try { ip = sock.address().address; } catch { /* no route */ }
        finish(ip && ip !== '0.0.0.0' ? ip : null);
      });
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });
}

// All LAN IPv4 addresses, best guess for the phones first:
// the default route when it is a real network card, then other real cards, then virtual ones.
export async function orderedLanIps() {
  const ifs = lanInterfaces();
  const def = await defaultRouteIp();
  const score = (i) => (i.virtual ? 2 : 0) + (i.address === def ? 0 : 1);
  return [...new Set(ifs.sort((a, b) => score(a) - score(b)).map((i) => i.address))];
}
