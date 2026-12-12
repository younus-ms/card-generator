'use strict';
/**
 * Local HTTP server. Binds to 127.0.0.1 only, rejects foreign Host headers,
 * requires a session token for every API call after unlock, and auto-locks the
 * vault after a configurable period of inactivity.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { Vault, VaultError, CURRENCIES, MAX_BATCH } = require('./vault');
const { EventLog } = require('./logger');
const codes = require('./codes');
const { cardsCsv, statusCsv, cardsXlsx, manifestForBatch } = require('./exports');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const VERSION = '2.0.0';
const MAX_BODY = 2 * 1024 * 1024;
const MAX_FAILED = 5;
const LOCKOUT_MS = 5 * 60 * 1000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

function send(res, status, body, headers) {
  const h = Object.assign(
    {
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store'
    },
    headers || {}
  );
  res.writeHead(status, h);
  res.end(body);
}

function json(res, status, obj) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8' });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new VaultError('body_too_large', 'Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(new VaultError('bad_json', 'Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function safeName(s) {
  return String(s || 'batch').replace(/[^\w\u0600-\u06FF .-]/g, '_').slice(0, 60).trim() || 'batch';
}

function startServer({ port = 4200, dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const vault = new Vault(dataDir);
  const log = new EventLog(dataDir);
  const securityFile = path.join(dataDir, 'security.json');

  const session = { token: null, lastActivity: 0 };
  const issuedCodes = new Map(); // batchId -> {serial: code}, session only

  function readSecurity() {
    try {
      return JSON.parse(fs.readFileSync(securityFile, 'utf8'));
    } catch (e) {
      return { failed: 0, lockedUntil: 0 };
    }
  }
  function writeSecurity(obj) {
    fs.writeFileSync(securityFile, JSON.stringify(obj), { mode: 0o600 });
  }

  function lockoutState() {
    const s = readSecurity();
    return { locked: s.lockedUntil > Date.now(), until: s.lockedUntil || 0, failed: s.failed || 0 };
  }

  function noteFailure() {
    const s = readSecurity();
    s.failed = (s.failed || 0) + 1;
    if (s.failed >= MAX_FAILED) {
      s.lockedUntil = Date.now() + LOCKOUT_MS;
      s.failed = 0;
    }
    writeSecurity(s);
    return lockoutState();
  }

  function clearFailures() {
    writeSecurity({ failed: 0, lockedUntil: 0 });
  }

  function idleMs() {
    const mins = vault.isUnlocked() ? vault.settings().autoLockMinutes : 15;
    return Math.max(1, mins) * 60 * 1000;
  }

  function touch() {
    session.lastActivity = Date.now();
  }

  function autoLockIfIdle() {
    if (!vault.isUnlocked()) return;
    if (session.lastActivity && Date.now() - session.lastActivity > idleMs()) {
      vault.lock();
      issuedCodes.clear();
      session.token = null;
      log.append({ level: 'info', category: 'session', action: 'session.auto_locked', details: { reason: 'idle' } });
    }
  }

  function requireAuth(req, res, opts) {
    const touchSession = !opts || opts.touch !== false;
    autoLockIfIdle();
    if (!vault.isUnlocked()) {
      json(res, 401, { error: 'locked', message: 'Vault is locked' });
      return false;
    }
    const token = req.headers['x-cardgen-token'];
    if (!session.token || token !== session.token) {
      json(res, 401, { error: 'bad_session', message: 'Session expired, unlock again' });
      return false;
    }
    if (touchSession) touch();
    return true;
  }

  function codesFor(batch) {
    const map = {};
    for (const c of batch.cards) if (c.code) map[c.serial] = c.code;
    const mem = issuedCodes.get(batch.id);
    if (mem) Object.assign(map, mem);
    return map;
  }

  async function handleApi(req, res, url) {
    const p = url.pathname;
    const method = req.method;

    // ---- public endpoints -------------------------------------------------
    if (p === '/api/health') return json(res, 200, { ok: true, version: VERSION });

    if (p === '/api/state' && method === 'GET') {
      autoLockIfIdle();
      return json(res, 200, {
        version: VERSION,
        initialized: vault.exists(),
        unlocked: vault.isUnlocked(),
        settings: vault.isUnlocked() ? vault.settings() : null,
        lockout: lockoutState(),
        currencies: CURRENCIES,
        maxBatch: MAX_BATCH,
        codeLengths: { short: codes.SHORT_TOTAL_CHARS, long: codes.LONG_CODE_CHARS }
      });
    }

    if (p === '/api/init' && method === 'POST') {
      if (vault.exists()) return json(res, 400, { error: 'already_initialized', message: 'Vault already exists' });
      const body = await readBody(req);
      if (String(body.password || '').length < 8) {
        return json(res, 400, { error: 'weak_password', message: 'Password must be at least 8 characters' });
      }
      vault.init(body.password, body.defaultLang);
      session.token = crypto.randomBytes(32).toString('hex');
      touch();
      log.append({ level: 'info', category: 'vault', action: 'vault.created', details: { lang: vault.settings().defaultLang } });
      return json(res, 200, { token: session.token, state: vault.publicState() });
    }

    if (p === '/api/unlock' && method === 'POST') {
      const lock = lockoutState();
      if (lock.locked) {
        return json(res, 429, { error: 'locked_out', message: 'Too many attempts', until: lock.until });
      }
      const body = await readBody(req);
      try {
        vault.unlock(body.password);
      } catch (e) {
        const state = noteFailure();
        log.append({ level: 'warn', category: 'auth', action: 'unlock.failed', details: { locked: state.locked, failed: state.failed } });
        return json(res, 401, { error: 'bad_password', message: 'Wrong password', lockout: state });
      }
      clearFailures();
      session.token = crypto.randomBytes(32).toString('hex');
      touch();
      log.append({ level: 'info', category: 'auth', action: 'unlock.ok', details: {} });
      return json(res, 200, { token: session.token, state: vault.publicState() });
    }

    // ---- authenticated ----------------------------------------------------
    // Heartbeat: reports the session state without counting as user activity,
    // otherwise a browser tab left open would keep the vault unlocked forever.
    if (p === '/api/ping' && method === 'GET') {
      if (!requireAuth(req, res, { touch: false })) return;
      const idleLeft = Math.max(0, Math.ceil((idleMs() - (Date.now() - session.lastActivity)) / 1000));
      return json(res, 200, { ok: true, idleSecondsLeft: idleLeft, idleMinutes: vault.settings().autoLockMinutes });
    }

    if (!requireAuth(req, res)) return;

    if (p === '/api/lock' && method === 'POST') {
      vault.lock();
      issuedCodes.clear();
      session.token = null;
      log.append({ level: 'info', category: 'session', action: 'session.locked', details: { reason: 'manual' } });
      return json(res, 200, { ok: true });
    }

    if (p === '/api/data' && method === 'GET') {
      return json(res, 200, { ...vault.publicState(), stats: vault.stats(), session: { idleMinutes: vault.settings().autoLockMinutes } });
    }

    if (p === '/api/settings' && method === 'POST') {
      const body = await readBody(req);
      const before = { ...vault.settings() };
      const after = vault.updateSettings(body);
      log.append({
        level: 'info', category: 'settings', action: 'settings.updated',
        details: { before: { defaultLang: before.defaultLang, autoLockMinutes: before.autoLockMinutes }, after: { defaultLang: after.defaultLang, autoLockMinutes: after.autoLockMinutes } }
      });
      return json(res, 200, { settings: after });
    }

    if (p === '/api/password' && method === 'POST') {
      const body = await readBody(req);
      try {
        vault.changePassword(body.oldPassword, body.newPassword);
      } catch (e) {
        log.append({ level: 'warn', category: 'auth', action: 'password.change_failed', details: { code: e.code || 'error' } });
        return json(res, 400, { error: e.code || 'error', message: e.message });
      }
      log.append({ level: 'info', category: 'auth', action: 'password.changed', details: {} });
      return json(res, 200, { ok: true });
    }

    if (p === '/api/products' && method === 'GET') {
      return json(res, 200, { products: vault.publicState().products });
    }

    if (p === '/api/products' && method === 'POST') {
      const body = await readBody(req);
      try {
        const product = vault.addProduct(body);
        log.append({
          level: 'info', category: 'product', action: 'product.created',
          details: { id: product.id, nameEn: product.nameEn, codeType: product.codeType, currency: product.currency, prefix: product.prefix }
        });
        return json(res, 200, { product: vault.publicState().products.find((x) => x.id === product.id) });
      } catch (e) {
        return json(res, 400, { error: e.code || 'error', message: e.message });
      }
    }

    if (p === '/api/products/rotate' && method === 'POST') {
      const body = await readBody(req);
      try {
        const product = vault.rotateKey(body.id);
        log.append({ level: 'warn', category: 'product', action: 'product.key_rotated', details: { id: product.id, fingerprint: product.fingerprint } });
        return json(res, 200, { product: vault.publicState().products.find((x) => x.id === product.id) });
      } catch (e) {
        return json(res, 400, { error: e.code || 'error', message: e.message });
      }
    }

    if (p === '/api/batches' && method === 'POST') {
      const body = await readBody(req);
      try {
        const result = vault.createBatch({
          productId: body.productId,
          name: body.name,
          count: body.count,
          valueMinor: body.valueMinor,
          currency: body.currency,
          expiryDate: body.expiryDate || null,
          storeCodes: !!body.storeCodes,
          note: body.note
        });
        issuedCodes.set(result.batch.id, result.codesBySerial);
        log.append({
          level: 'info', category: 'batch', action: 'batch.created',
          details: {
            batchId: result.batch.id, seq: result.batch.seq, product: result.batch.productNameEn,
            codeType: result.batch.codeType, count: result.batch.count, valueMinor: result.batch.valueMinor,
            currency: result.batch.currency, expiry: result.batch.expiryDate, storedCodes: result.batch.storeCodes
          }
        });
        return json(res, 200, {
          batch: result.batch,
          codes: result.codesBySerial,
          plaintext: result.plaintext
        });
      } catch (e) {
        log.append({ level: 'error', category: 'batch', action: 'batch.create_failed', details: { code: e.code || 'error', message: e.message } });
        return json(res, 400, { error: e.code || 'error', message: e.message });
      }
    }

    const batchMatch = p.match(/^\/api\/batches\/([a-z0-9]+)(\/[a-z0-9.\-]+)?$/);
    if (batchMatch) {
      const id = batchMatch[1];
      const sub = batchMatch[2] || '';
      let batch;
      try {
        batch = vault.getBatch(id);
      } catch (e) {
        return json(res, 404, { error: 'batch_not_found', message: 'Batch not found' });
      }
      const map = codesFor(batch);
      const haveCodes = Object.keys(map).length > 0;

      if (sub === '' && method === 'GET') {
        return json(res, 200, {
          batch,
          codes: haveCodes ? map : null,
          hasCodes: haveCodes,
          codesStored: !!batch.storeCodes
        });
      }
      if (sub === '/export.csv' && method === 'GET') {
        if (!haveCodes) return json(res, 409, { error: 'no_codes', message: 'Codes are not available for this batch anymore' });
        log.append({ level: 'info', category: 'export', action: 'export.csv', details: { batchId: id, count: Object.keys(map).length } });
        return send(res, 200, cardsCsv(batch, map), {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="' + safeName(batch.prefix + '-' + batch.seq + '-' + batch.name) + '.csv"'
        });
      }
      if (sub === '/export.xlsx' && method === 'GET') {
        if (!haveCodes) return json(res, 409, { error: 'no_codes', message: 'Codes are not available for this batch anymore' });
        log.append({ level: 'info', category: 'export', action: 'export.xlsx', details: { batchId: id, count: Object.keys(map).length } });
        return send(res, 200, cardsXlsx(batch, map), {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="' + safeName(batch.prefix + '-' + batch.seq + '-' + batch.name) + '.xlsx"'
        });
      }
      if (sub === '/status.csv' && method === 'GET') {
        log.append({ level: 'info', category: 'export', action: 'export.status_csv', details: { batchId: id } });
        return send(res, 200, statusCsv(batch), {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="' + safeName(batch.prefix + '-' + batch.seq + '-status') + '.csv"'
        });
      }
      if (sub === '/manifest.json' && method === 'GET') {
        const product = vault.getProduct(batch.productId);
        const manifest = manifestForBatch(batch, product, vault.privateKeyObject(product));
        log.append({ level: 'info', category: 'export', action: 'export.manifest', details: { batchId: id, count: batch.count } });
        return send(res, 200, JSON.stringify(manifest, null, 2), {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': 'attachment; filename="' + safeName(batch.prefix + '-' + batch.seq + '-import') + '.json"'
        });
      }
      if (sub === '/card-status' && method === 'POST') {
        const body = await readBody(req);
        try {
          const card = vault.setCardStatus(id, body.serial, body.status, body.note);
          log.append({
            level: 'info', category: 'card', action: 'card.status_changed',
            details: { batchId: id, serial: card.serial, status: card.status, last4: card.last4 }
          });
          return json(res, 200, { card });
        } catch (e) {
          return json(res, 400, { error: e.code || 'error', message: e.message });
        }
      }
    }

    if (p === '/api/verify' && method === 'POST') {
      const body = await readBody(req);
      const raw = String(body.code || '');
      const clean = codes.normalizeCode(raw);
      const result = { found: false, checksumValid: null, signatureValid: null, product: null, card: null, batch: null };
      if (!clean) return json(res, 400, { error: 'empty_code', message: 'Enter a card code' });

      if (clean.length === codes.SHORT_TOTAL_CHARS) {
        result.codeType = 'short';
        result.checksumValid = codes.shortChecksumValid(clean);
      } else if (clean.length === codes.LONG_CODE_CHARS) {
        result.codeType = 'long';
        for (const prod of vault.products().filter((x) => x.codeType === 'long')) {
          const v = codes.verifyLongCode(clean, Buffer.from(prod.publicKey, 'base64'), vault.publicKeyObject(prod));
          if (v.ok) {
            result.signatureValid = true;
            result.product = { id: prod.id, nameAr: prod.nameAr, nameEn: prod.nameEn, currency: prod.currency };
            result.payload = v.payload;
            break;
          }
          result.signatureValid = false;
        }
      } else {
        result.codeType = 'unknown';
      }
      const hit = vault.findCardByCode(clean);
      if (hit) {
        result.found = true;
        result.card = { serial: hit.card.serial, status: hit.card.status, last4: hit.card.last4, usedAt: hit.card.usedAt };
        result.batch = {
          id: hit.batch.id, name: hit.batch.name, productNameAr: hit.batch.productNameAr,
          productNameEn: hit.batch.productNameEn, valueMinor: hit.batch.valueMinor,
          currency: hit.batch.currency, expiryDate: hit.batch.expiryDate
        };
        if (!result.product) {
          const prod = vault.products().find((x) => x.id === hit.batch.productId);
          if (prod) result.product = { id: prod.id, nameAr: prod.nameAr, nameEn: prod.nameEn, currency: prod.currency };
        }
      }
      log.append({
        level: result.found ? 'info' : 'warn', category: 'verify', action: result.found ? 'verify.found' : 'verify.not_found',
        details: { codeType: result.codeType, checksumValid: result.checksumValid, signatureValid: result.signatureValid, serial: result.card ? result.card.serial : null, last4: clean.slice(-4) }
      });
      return json(res, 200, result);
    }

    if (p === '/api/logs' && method === 'GET') {
      const q = Object.fromEntries(url.searchParams.entries());
      const { total, events } = log.query({ from: q.from, to: q.to, level: q.level, category: q.category, q: q.q, limit: q.limit || 500 });
      return json(res, 200, { total, events });
    }

    if (p === '/api/logs/export' && method === 'GET') {
      const q = Object.fromEntries(url.searchParams.entries());
      const { total, events } = log.query({ from: q.from, to: q.to, level: q.level, category: q.category, q: q.q });
      const format = q.format === 'csv' ? 'csv' : 'jsonl';
      log.append({ level: 'info', category: 'export', action: 'export.logs', details: { format, count: total } });
      const body = format === 'csv' ? EventLog.toCsv(events) : EventLog.toJsonl(events);
      return send(res, 200, body, {
        'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8',
        'Content-Disposition': 'attachment; filename="cardgen-events.' + format + '"'
      });
    }

    if (p === '/api/logs/integrity' && method === 'GET') {
      const result = log.verify();
      log.append({ level: result.ok ? 'info' : 'error', category: 'log', action: 'log.integrity_check', details: { ok: result.ok, checked: result.checked } });
      return json(res, 200, result);
    }

    if (p === '/api/backup' && method === 'GET') {
      log.append({ level: 'info', category: 'vault', action: 'vault.backup_downloaded', details: {} });
      const buf = fs.readFileSync(vault.file);
      return send(res, 200, buf, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="vault-' + new Date().toISOString().slice(0, 10) + '.enc"'
      });
    }

    return json(res, 404, { error: 'not_found', message: 'Unknown endpoint' });
  }

  function serveStatic(req, res, url) {
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const filePath = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
    if (!filePath.startsWith(PUBLIC_DIR)) return send(res, 403, 'Forbidden');
    fs.readFile(filePath, (err, data) => {
      if (err) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
      const ext = path.extname(filePath).toLowerCase();
      send(res, 200, data, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        'X-Frame-Options': 'DENY'
      });
    });
  }

  const server = http.createServer((req, res) => {
    const host = String(req.headers.host || '');
    const hostOk = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host);
    if (!hostOk) {
      return send(res, 421, 'Misdirected request', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/')) {
      handleApi(req, res, url).catch((e) => {
        if (!res.headersSent) json(res, 500, { error: 'server_error', message: e && e.message ? e.message : 'error' });
      });
      return;
    }
    if (req.method !== 'GET') return send(res, 405, 'Method not allowed');
    serveStatic(req, res, url);
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const actual = server.address().port;
      log.append({ level: 'info', category: 'app', action: 'app.started', details: { version: VERSION, port: actual, node: process.version } });
      resolve({ port: actual, dataDir, server, vault, log });
    });
  });
}

module.exports = { startServer, VERSION };
