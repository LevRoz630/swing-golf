// Owner: server-phone. Self-signed certificate made with openssl. See SPEC.md section 4.1.
//
// The files are reused on later runs so the exception a phone accepted keeps working.
// A new certificate is made only when a host we need now is missing from the SAN list
// (or the files are missing, broken or about to expire).

import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { X509Certificate, createPrivateKey } from 'node:crypto';

const ALWAYS = ['localhost', '127.0.0.1'];
const DAYS = 3650;
const MAX_HOSTS = 24;

// "DNS:localhost, IP Address:127.0.0.1" -> ['localhost', '127.0.0.1']
export function sanHosts(certPem) {
  const x = new X509Certificate(certPem);
  return String(x.subjectAltName || '')
    .split(',')
    .map((p) => p.trim())
    .map((p) => (p.startsWith('DNS:') ? p.slice(4) : p.startsWith('IP Address:') ? p.slice(11) : ''))
    .filter(Boolean);
}

function readExisting(keyPath, certPath) {
  try {
    const key = fs.readFileSync(keyPath, 'utf8');
    const cert = fs.readFileSync(certPath, 'utf8');
    const x = new X509Certificate(cert);
    if (!x.checkPrivateKey(createPrivateKey(key))) return null;
    if (Date.parse(x.validTo) - Date.now() < 7 * 86400 * 1000) return null;
    return { key, cert, hosts: sanHosts(cert) };
  } catch {
    return null;
  }
}

export function ensureCert({ certDir, hosts = [] } = {}) {
  if (!certDir) throw new Error('ensureCert needs certDir');
  const keyPath = path.join(certDir, 'key.pem');
  const certPath = path.join(certDir, 'cert.pem');
  const wanted = [...new Set([...ALWAYS, ...hosts.filter((h) => typeof h === 'string' && /^[A-Za-z0-9.-]+$/.test(h))])];

  const old = readExisting(keyPath, certPath);
  if (old && wanted.every((h) => old.hosts.includes(h))) {
    return { key: old.key, cert: old.cert, hosts: old.hosts, generated: false };
  }

  // Keep the addresses of networks seen before, so moving between two networks
  // does not make a new certificate every time.
  const all = [...new Set([...wanted, ...(old ? old.hosts : [])])].slice(0, MAX_HOSTS);
  const san = all.map((h) => (net.isIP(h) ? `IP:${h}` : `DNS:${h}`)).join(',');

  fs.mkdirSync(certDir, { recursive: true });
  const tmpKey = path.join(certDir, `key.${process.pid}.tmp`);
  const tmpCert = path.join(certDir, `cert.${process.pid}.tmp`);
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', String(DAYS),
      '-keyout', tmpKey, '-out', tmpCert,
      '-subj', '/CN=Swing Golf local/O=Swing Golf',
      '-addext', `subjectAltName=${san}`,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    fs.chmodSync(tmpKey, 0o600);
    fs.renameSync(tmpKey, keyPath);
    fs.renameSync(tmpCert, certPath);
  } catch (err) {
    for (const f of [tmpKey, tmpCert]) { try { fs.unlinkSync(f); } catch { /* not there */ } }
    const detail = err && err.code === 'ENOENT' ? 'openssl was not found. Install openssl.' : String((err && err.stderr) || (err && err.message) || err).trim();
    throw new Error(`Could not make the certificate. ${detail}`);
  }
  const key = fs.readFileSync(keyPath, 'utf8');
  const cert = fs.readFileSync(certPath, 'utf8');
  return { key, cert, hosts: sanHosts(cert), generated: true };
}
