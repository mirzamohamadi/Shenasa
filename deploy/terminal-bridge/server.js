#!/usr/bin/env node
/*
 * deploy/terminal-bridge/server.js — Zero-dependency hardened WebSocket shell
 * bridge for Shenasa OS Terminal Mode.
 *
 * Security controls:
 *   1. Origin allowlist (ALLOWED_ORIGINS) to prevent CSWSH.
 *   2. Real Kanidm authentication via GET ${KANIDM_API_URL}/self using the
 *      client's Bearer token (or forwarded Cookie header).
 *   3. Server-side RBAC check against REQUIRED_ROLES (default:
 *      system_admins,idm_admins).
 *   4. Idle timeout (IDLE_TIMEOUT_SEC, default 600s) & max concurrent
 *      sessions (MAX_SESSIONS, default 4).
 *   5. Structured JSON audit logging to stdout.
 */
'use strict';

const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT || 8085);
const BIND = process.env.BIND || '127.0.0.1';
const KANIDM_API_URL = (process.env.KANIDM_API_URL || 'https://kanidm:8443/v1').replace(/\/+$/, '');
const KANIDM_CA_FILE = process.env.KANIDM_CA_FILE || '';
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const REQUIRED_ROLES = (process.env.REQUIRED_ROLES || 'system_admins,idm_admins').split(',').map((s) => s.trim()).filter(Boolean);
const SHELL_BIN = process.env.SHELL_BIN || '/bin/sh';
const IDLE_TIMEOUT_MS = Math.max(30, Number(process.env.IDLE_TIMEOUT_SEC || 600)) * 1000;
const MAX_SESSIONS = Math.max(1, Number(process.env.MAX_SESSIONS || 4));
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

let caCert = undefined;
if (KANIDM_CA_FILE && fs.existsSync(KANIDM_CA_FILE)) {
  caCert = fs.readFileSync(KANIDM_CA_FILE);
}

let activeSessions = 0;

function audit(event, details) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), component: 'terminal-bridge', event, ...details }));
}

function stripDomain(spn) {
  const s = String(spn || '');
  const at = s.indexOf('@');
  return at >= 0 ? s.slice(0, at) : s;
}

function verifyKanidmUser(bearer, cookieHeader) {
  return new Promise((resolve, reject) => {
    const url = new URL(KANIDM_API_URL + '/self');
    const mod = url.protocol === 'https:' ? https : http;
    const headers = { Accept: 'application/json' };
    if (bearer) headers.Authorization = 'Bearer ' + bearer;
    if (cookieHeader) headers.Cookie = cookieHeader;
    const req = mod.request(url, { method: 'GET', headers, ca: caCert, timeout: 8000 }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          return reject(new Error('Kanidm authentication failed (HTTP ' + res.statusCode + ')'));
        }
        try {
          const json = JSON.parse(body);
          const entry = json && json.youare && json.youare.attrs ? json.youare : json;
          const attrs = (entry && entry.attrs) || {};
          const name = (attrs.name && attrs.name[0]) || (attrs.spn && attrs.spn[0]) || 'unknown';
          const memberof = (attrs.memberof || []).map(stripDomain);
          const allowed = REQUIRED_ROLES.some((r) => memberof.includes(r));
          if (!allowed) {
            return reject(new Error('Forbidden: requires one of [' + REQUIRED_ROLES.join(', ') + ']'));
          }
          resolve({ name, roles: memberof });
        } catch (e) {
          reject(new Error('Invalid /v1/self response from Kanidm'));
        }
      });
    });
    req.on('error', (err) => reject(new Error('Cannot reach Kanidm: ' + err.message)));
    req.on('timeout', () => { req.destroy(); reject(new Error('Kanidm auth timeout')); });
    req.end();
  });
}

// ---- Minimal RFC 6455 WebSocket frame helpers ----------------------------
function sendFrame(socket, opcode, payloadBuf) {
  if (socket.destroyed) return;
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  socket.write(Buffer.concat([header, payloadBuf]));
}

function sendJson(socket, obj) {
  sendFrame(socket, 0x1, Buffer.from(JSON.stringify(obj), 'utf8'));
}

function closeWs(socket, code, reason) {
  const rBuf = Buffer.from(String(reason || ''), 'utf8');
  const buf = Buffer.alloc(2 + rBuf.length);
  buf.writeUInt16BE(code || 1000, 0);
  rBuf.copy(buf, 2);
  try { sendFrame(socket, 0x8, buf); } catch (e) {}
  try { socket.end(); } catch (e) {}
}

function createFrameParser(onMessage, onClose) {
  let buf = Buffer.alloc(0);
  return function push(chunk) {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      if (len > 256 * 1024) { onClose(1009, 'Frame too large'); return; }
      const total = offset + (masked ? 4 : 0) + len;
      if (buf.length < total) return;
      let payload = buf.subarray(offset + (masked ? 4 : 0), total);
      if (masked) {
        const mask = buf.subarray(offset, offset + 4);
        const unmasked = Buffer.alloc(len);
        for (let i = 0; i < len; i++) unmasked[i] = payload[i] ^ mask[i & 3];
        payload = unmasked;
      }
      buf = buf.subarray(total);
      if (opcode === 0x8) { onClose(1000, 'client closed'); return; }
      if (opcode === 0x9) { onMessage('__ping__', payload); continue; }
      if (opcode === 0x1) onMessage('text', payload.toString('utf8'));
    }
  };
}

const server = http.createServer((req, res) => {
  if (req.url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, activeSessions }));
    return;
  }
  res.writeHead(404);
  res.end('Not Found');
});

server.on('upgrade', (req, socket) => {
  const origin = String(req.headers.origin || '').toLowerCase();
  if (ALLOWED_ORIGINS.length && (!origin || !ALLOWED_ORIGINS.includes(origin))) {
    audit('ws_rejected_origin', { origin, remote: req.socket.remoteAddress });
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  if (activeSessions >= MAX_SESSIONS) {
    socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
    socket.destroy();
    return;
  }
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return;
  }
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
  );

  activeSessions++;
  let authed = false;
  let child = null;
  let userName = '';
  let idleTimer = null;

  function cleanup(reason) {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    if (child) {
      try { child.kill('SIGTERM'); } catch (e) {}
      child = null;
    }
    if (authed) audit('session_closed', { user: userName, reason });
    activeSessions = Math.max(0, activeSessions - 1);
  }

  function resetIdle() {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      sendJson(socket, { type: 'error', message: 'Session closed due to inactivity.' });
      closeWs(socket, 1000, 'idle timeout');
    }, IDLE_TIMEOUT_MS);
  }
  resetIdle();

  const parse = createFrameParser(async (kind, data) => {
    if (kind === '__ping__') { sendFrame(socket, 0xA, data); return; }
    resetIdle();
    let msg;
    try { msg = JSON.parse(data); } catch (e) { return; }
    if (!authed) {
      if (msg.type !== 'auth') {
        sendJson(socket, { type: 'error', message: 'Authentication frame required first.' });
        closeWs(socket, 1008, 'unauthenticated');
        return;
      }
      try {
        const who = await verifyKanidmUser(msg.token || '', req.headers.cookie || '');
        authed = true;
        userName = who.name;
        audit('session_opened', { user: userName, remote: req.socket.remoteAddress });
        child = spawn(SHELL_BIN, [], {
          env: {
            PATH: process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
            HOME: process.env.HOME || '/tmp',
            TERM: 'dumb',
            KANIDM_URL: KANIDM_API_URL.replace(/\/v1$/, '')
          },
          stdio: ['pipe', 'pipe', 'pipe']
        });
        child.stdout.on('data', (chunk) => sendJson(socket, { type: 'output', data: chunk.toString('utf8') }));
        child.stderr.on('data', (chunk) => sendJson(socket, { type: 'output', data: chunk.toString('utf8') }));
        child.on('exit', (code) => {
          sendJson(socket, { type: 'output', data: '\n[shell exited with code ' + code + ']\n' });
          closeWs(socket, 1000, 'shell exited');
        });
        sendJson(socket, { type: 'ready', user: userName });
      } catch (err) {
        audit('auth_denied', { reason: err.message, remote: req.socket.remoteAddress });
        sendJson(socket, { type: 'error', message: err.message });
        closeWs(socket, 1008, 'auth failed');
      }
      return;
    }
    if (msg.type === 'input' && child && child.stdin && !child.stdin.destroyed) {
      if (msg.data === '\x03') {
        try { child.kill('SIGINT'); } catch (e) {}
      } else {
        child.stdin.write(String(msg.data || ''));
      }
    }
  }, (code, reason) => {
    closeWs(socket, code, reason);
  });

  socket.on('data', parse);
  socket.on('close', () => cleanup('socket_closed'));
  socket.on('error', () => cleanup('socket_error'));
});

server.listen(PORT, BIND, () => {
  audit('bridge_started', { bind: BIND, port: PORT, kanidm: KANIDM_API_URL, requiredRoles: REQUIRED_ROLES });
});
