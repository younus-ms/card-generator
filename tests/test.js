'use strict';
/**
 * Self-check suite. Runs with plain Node (no dependencies):
 *   node tests/test.js
 * Covers code formats, vault encryption, exports, log chain and the HTTP API.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

const codes = require('../src/codes');
const { Vault, VaultError } = require('../src/vault');
const { EventLog } = require('../src/logger');
const { cardsCsv, cardsXlsx, manifestForBatch, verifyManifest, statusCsv } = require('../src/exports');
const { startServer } = require('../src/server');

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
      console.log('  ok   ' + name);
    })
    .catch((err) => {
      failed++;
      failures.push({ name, err });
      console.log('  FAIL ' + name + ' -> ' + (err && err.message ? err.message : err));
    });
}

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'cardgen-test-'));
}

async function run() {
  console.log('CardGen self-check');
  console.log('Node ' + process.version);
  console.log('\n[codes]');

  await test('short code has 25 characters from the safe alphabet', () => {
    for (let i = 0; i < 500; i++) {
      const c = codes.makeShortCode();
      assert.strictEqual(c.length, 25);
      for (const ch of c) assert.ok(codes.ALPHABET.indexOf(ch) >= 0, 'bad char ' + ch);
      assert.ok(!/[ILOU]/.test(c), 'ambiguous letter in code');
    }
  });

  await test('short codes are unique across 20000 draws', () => {
    const seen = new Set();
    for (let i = 0; i < 20000; i++) seen.add(codes.makeShortCode());
    assert.strictEqual(seen.size, 20000);
  });

  await test('checksum catches a single wrong character', () => {
    const c = codes.makeShortCode();
    const chars = c.split('');
    let caught = 0;
    for (let i = 0; i < 25; i++) {
      const copy = chars.slice();
      const idx = codes.ALPHABET.indexOf(copy[i]);
      copy[i] = codes.ALPHABET[(idx + 7) % 32];
      if (!codes.shortChecksumValid(copy.join(''))) caught++;
    }
    assert.strictEqual(caught, 25);
  });

  await test('checksum catches swapped neighbours', () => {
    const c = codes.makeShortCode();
    let caught = 0;
    for (let i = 0; i < 23; i++) {
      const copy = c.split('');
      const tmp = copy[i];
      copy[i] = copy[i + 1];
      copy[i + 1] = tmp;
      if (!codes.shortChecksumValid(copy.join(''))) caught++;
    }
    assert.ok(caught >= 21, 'swap detection too weak: ' + caught + '/23');
  });

  await test('typed code with dashes and lower case still validates', () => {
    const c = codes.makeShortCode();
    const grouped = codes.groupShort(c).toLowerCase();
    assert.ok(codes.shortChecksumValid(grouped));
    assert.strictEqual(codes.normalizeCode(grouped), c);
  });

  await test('long code is 127 characters and verifies with the product key', () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const der = publicKey.export({ type: 'spki', format: 'der' });
    const code = codes.makeLongCode({ privateKey, publicKeyDer: der, valueMinor: 7500, expiryDays: 90 });
    assert.strictEqual(code.length, codes.LONG_CODE_CHARS);
    const v = codes.verifyLongCode(code, der, publicKey);
    assert.ok(v.ok, 'signature did not verify');
    assert.strictEqual(v.payload.valueMinor, 7500);
    assert.strictEqual(v.payload.expiryDays, 90);
    assert.ok(v.payload.matchesProduct);
  });

  await test('tampered long code is rejected', () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const der = publicKey.export({ type: 'spki', format: 'der' });
    const code = codes.makeLongCode({ privateKey, publicKeyDer: der, valueMinor: 1000, expiryDays: 0 });
    let rejected = 0;
    for (let i = 0; i < 20; i++) {
      const pos = Math.floor(Math.random() * code.length);
      const ch = code[pos] === 'A' ? 'B' : 'A';
      const tampered = code.slice(0, pos) + ch + code.slice(pos + 1);
      const v = codes.verifyLongCode(tampered, der, publicKey);
      if (!v.ok) rejected++;
    }
    assert.strictEqual(rejected, 20);
  });

  await test('long code from one product does not verify with another key', () => {
    const a = crypto.generateKeyPairSync('ed25519');
    const b = crypto.generateKeyPairSync('ed25519');
    const derA = a.publicKey.export({ type: 'spki', format: 'der' });
    const code = codes.makeLongCode({ privateKey: a.privateKey, publicKeyDer: derA, valueMinor: 100, expiryDays: 0 });
    const v = codes.verifyLongCode(code, b.publicKey.export({ type: 'spki', format: 'der' }), b.publicKey);
    assert.strictEqual(v.ok, false);
    assert.strictEqual(v.reason, 'bad_signature');
  });

  console.log('\n[vault]');

  await test('vault init, lock, reopen, wrong password rejected', () => {
    const dir = tmpDir();
    const v = new Vault(dir);
    v.init('Password123', 'ar');
    assert.strictEqual(v.products().length, 3);
    v.lock();
    const v2 = new Vault(dir);
    assert.throws(() => v2.unlock('Password124'), (e) => e.code === 'bad_password');
    v2.unlock('Password123');
    assert.strictEqual(v2.products().length, 3);
  });

  await test('vault file is encrypted (no plain text, no codes)', () => {
    const dir = tmpDir();
    const v = new Vault(dir);
    v.init('Password123', 'ar');
    const r = v.createBatch({ productId: v.products()[0].id, name: 'SecretBatchName', count: 5, valueMinor: 5000, storeCodes: true });
    const raw = fs.readFileSync(v.file, 'utf8');
    assert.ok(!raw.includes('SecretBatchName'), 'batch name readable in vault file');
    assert.ok(!raw.includes(r.plaintext[0].raw), 'card code readable in vault file');
    assert.ok(raw.includes('aes-256-gcm') || raw.includes('"version":2'));
  });

  await test('batch creation stores only hashes unless asked', () => {
    const dir = tmpDir();
    const v = new Vault(dir);
    v.init('Password123', 'ar');
    const p = v.products()[0];
    const r = v.createBatch({ productId: p.id, name: 'h', count: 10, valueMinor: 1000 });
    assert.strictEqual(r.batch.cards.length, 10);
    assert.ok(r.batch.cards.every((c) => !c.code), 'codes should not be stored');
    assert.ok(r.batch.cards.every((c) => /^[a-f0-9]{64}$/.test(c.hash)));
    assert.strictEqual(r.plaintext.length, 10);
    const r2 = v.createBatch({ productId: p.id, name: 's', count: 3, valueMinor: 1000, storeCodes: true });
    assert.ok(r2.batch.cards.every((c) => typeof c.code === 'string' && c.code.length === codes.LONG_CODE_CHARS));
  });

  await test('codes are unique inside a batch and against earlier batches', () => {
    const dir = tmpDir();
    const v = new Vault(dir);
    v.init('Password123', 'ar');
    const shortProduct = v.products().find((p) => p.codeType === 'short');
    const a = v.createBatch({ productId: shortProduct.id, name: 'a', count: 300, valueMinor: 500 });
    const b = v.createBatch({ productId: shortProduct.id, name: 'b', count: 300, valueMinor: 500 });
    const all = new Set();
    a.plaintext.concat(b.plaintext).forEach((c) => all.add(c.raw));
    assert.strictEqual(all.size, 600);
  });

  await test('serials are sequential per product', () => {
    const dir = tmpDir();
    const v = new Vault(dir);
    v.init('Password123', 'ar');
    const p = v.products()[0];
    const r = v.createBatch({ productId: p.id, name: 'x', count: 3, valueMinor: 100 });
    assert.deepStrictEqual(r.batch.cards.map((c) => c.serial), [p.prefix + '-0001-00001', p.prefix + '-0001-00002', p.prefix + '-0001-00003']);
    const r2 = v.createBatch({ productId: p.id, name: 'y', count: 1, valueMinor: 100 });
    assert.strictEqual(r2.batch.cards[0].serial, p.prefix + '-0002-00001');
  });

  await test('value, count and expiry validation', () => {
    const dir = tmpDir();
    const v = new Vault(dir);
    v.init('Password123', 'ar');
    const p = v.products()[0];
    assert.throws(() => v.createBatch({ productId: p.id, count: 0, valueMinor: 100 }), (e) => e.code === 'invalid_count');
    assert.throws(() => v.createBatch({ productId: p.id, count: 5001, valueMinor: 100 }), (e) => e.code === 'invalid_count');
    assert.throws(() => v.createBatch({ productId: p.id, count: 1, valueMinor: 0 }), (e) => e.code === 'invalid_value');
    assert.throws(() => v.createBatch({ productId: p.id, count: 1, valueMinor: 100, expiryDate: '2020-01-01' }), (e) => e.code === 'expiry_in_past');
  });

  await test('card status changes persist', () => {
    const dir = tmpDir();
    const v = new Vault(dir);
    v.init('Password123', 'ar');
    const p = v.products()[0];
    const r = v.createBatch({ productId: p.id, name: 'st', count: 2, valueMinor: 100 });
    v.setCardStatus(r.batch.id, r.batch.cards[0].serial, 'used', 'redeemed in test');
    v.lock();
    const v2 = new Vault(dir);
    v2.unlock('Password123');
    const b = v2.getBatch(r.batch.id);
    assert.strictEqual(b.cards[0].status, 'used');
    assert.ok(b.cards[0].usedAt);
    assert.strictEqual(b.cards[1].status, 'active');
  });

  await test('find card by code after reopening (normalized lookup)', () => {
    const dir = tmpDir();
    const v = new Vault(dir);
    v.init('Password123', 'ar');
    const p = v.products().find((x) => x.codeType === 'short');
    const r = v.createBatch({ productId: p.id, name: 'lookup', count: 1, valueMinor: 100 });
    v.lock();
    const v2 = new Vault(dir);
    v2.unlock('Password123');
    const hit = v2.findCardByCode(codes.groupShort(r.plaintext[0].raw).toLowerCase());
    assert.ok(hit, 'card not found by code');
    assert.strictEqual(hit.card.serial, r.batch.cards[0].serial);
  });

  await test('password change re-encrypts the vault', () => {
    const dir = tmpDir();
    const v = new Vault(dir);
    v.init('Password123', 'ar');
    v.createBatch({ productId: v.products()[0].id, name: 'keep', count: 2, valueMinor: 100 });
    v.changePassword('Password123', 'AnotherPass99');
    const v2 = new Vault(dir);
    assert.throws(() => v2.unlock('Password123'));
    v2.unlock('AnotherPass99');
    assert.strictEqual(v2.batches().length, 1);
  });

  await test('products get independent keys', () => {
    const dir = tmpDir();
    const v = new Vault(dir);
    v.init('Password123', 'ar');
    const keys = v.products().map((p) => p.publicKey);
    assert.strictEqual(new Set(keys).size, keys.length);
    const before = v.products()[0].publicKey;
    v.rotateKey(v.products()[0].id);
    assert.notStrictEqual(v.products()[0].publicKey, before);
  });

  console.log('\n[exports]');

  await test('CSV has BOM, header and one row per card', () => {
    const dir = tmpDir();
    const v = new Vault(dir);
    v.init('Password123', 'ar');
    const p = v.products().find((x) => x.codeType === 'short');
    const r = v.createBatch({ productId: p.id, name: 'عرض نوفمبر', count: 4, valueMinor: 2500 });
    const csv = cardsCsv(r.batch, r.codesBySerial);
    assert.ok(csv.charCodeAt(0) === 0xfeff, 'missing BOM');
    const lines = csv.replace(/^\ufeff/, '').split('\r\n').filter(Boolean);
    assert.strictEqual(lines.length, 5);
    assert.ok(lines[0].startsWith('serial,code,value'));
    assert.ok(lines[1].includes('25.00'));
    assert.ok(lines[1].includes(codes.present(r.plaintext[0].raw, 'short')));
  });

  await test('status CSV lists every card with its state', () => {
    const dir = tmpDir();
    const v = new Vault(dir);
    v.init('Password123', 'ar');
    const r = v.createBatch({ productId: v.products()[0].id, name: 's', count: 3, valueMinor: 100 });
    const csv = statusCsv(r.batch).replace(/^\ufeff/, '');
    assert.strictEqual(csv.split('\r\n').filter(Boolean).length, 4);
    assert.ok(csv.includes('active'));
  });

  await test('xlsx is a valid zip with the expected parts', () => {
    const dir = tmpDir();
    const v = new Vault(dir);
    v.init('Password123', 'ar');
    const r = v.createBatch({ productId: v.products()[0].id, name: 'excel', count: 3, valueMinor: 900 });
    const buf = cardsXlsx(r.batch, r.codesBySerial);
    assert.strictEqual(buf.slice(0, 2).toString(), 'PK');
    const text = buf.toString('latin1');
    ['[Content_Types].xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml', 'xl/styles.xml'].forEach((part) => {
      assert.ok(text.includes(part), 'missing part ' + part);
    });
  });

  await test('signed import manifest verifies and rejects edits', () => {
    const dir = tmpDir();
    const v = new Vault(dir);
    v.init('Password123', 'ar');
    const p = v.products()[0];
    const r = v.createBatch({ productId: p.id, name: 'imp', count: 5, valueMinor: 3000 });
    const manifest = manifestForBatch(r.batch, p, v.privateKeyObject(p));
    assert.deepStrictEqual(verifyManifest(manifest), { ok: true });
    const edited = JSON.parse(JSON.stringify(manifest));
    edited.batch.valueMinor = 999999;
    assert.strictEqual(verifyManifest(edited).ok, false);
    const edited2 = JSON.parse(JSON.stringify(manifest));
    edited2.cards.push({ serial: 'FAKE-0001-00001', hash: 'f'.repeat(64), last4: 'FFFF', status: 'active' });
    assert.strictEqual(verifyManifest(edited2).ok, false);
    // manifest must not leak usable codes
    assert.ok(!JSON.stringify(manifest).includes(r.plaintext[0].raw));
  });

  console.log('\n[logs]');

  await test('log chain verifies and detects an edited line', () => {
    const dir = tmpDir();
    const log = new EventLog(dir);
    for (let i = 0; i < 5; i++) log.append({ level: 'info', category: 'test', action: 'event.' + i, details: { i } });
    assert.strictEqual(log.verify().ok, true);
    const file = path.join(dir, 'logs', fs.readdirSync(path.join(dir, 'logs'))[0]);
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines[1] = lines[1].replace('"i":1', '"i":99');
    assert.ok(lines[1].includes('"i":99'), 'edit did not apply');
    fs.writeFileSync(file, lines.join('\n'));
    const res = log.verify();
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.brokenAt.line, 2);
  });

  await test('log survives restart and keeps the chain', () => {
    const dir = tmpDir();
    const log = new EventLog(dir);
    log.append({ level: 'info', category: 'a', action: 'one' });
    const log2 = new EventLog(dir);
    log2.append({ level: 'info', category: 'a', action: 'two' });
    assert.strictEqual(log2.verify().ok, true);
    assert.strictEqual(log2.query({}).total, 2);
  });

  await test('log filters by level, category and text', () => {
    const dir = tmpDir();
    const log = new EventLog(dir);
    log.append({ level: 'info', category: 'batch', action: 'batch.created', details: { product: 'Qaraa' } });
    log.append({ level: 'warn', category: 'auth', action: 'unlock.failed', details: {} });
    assert.strictEqual(log.query({ level: 'warn' }).total, 1);
    assert.strictEqual(log.query({ category: 'batch' }).total, 1);
    assert.strictEqual(log.query({ q: 'qaraa' }).total, 1);
    assert.strictEqual(log.query({}).total, 2);
  });

  await test('CSV log export quotes details JSON', () => {
    const dir = tmpDir();
    const log = new EventLog(dir);
    log.append({ level: 'info', category: 'x', action: 'y', details: { note: 'a,b' } });
    const csv = EventLog.toCsv(log.readAll());
    assert.ok(csv.split('\n')[0].includes('details'));
    assert.ok(csv.includes('""note""'));
  });

  console.log('\n[server api]');

  const dataDir = tmpDir('cardgen-api-');
  const info = await startServer({ port: 0, dataDir });
  const base = 'http://127.0.0.1:' + info.port;
  let token = null;

  await test('state reports uninitialized vault', async () => {
    const r = await fetch(base + '/api/state').then((x) => x.json());
    assert.strictEqual(r.initialized, false);
    assert.strictEqual(r.unlocked, false);
  });

  await test('init creates the vault and returns a session token', async () => {
    const r = await fetch(base + '/api/init', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'ApiPassword1', defaultLang: 'ar' })
    }).then((x) => x.json());
    assert.ok(r.token && r.token.length >= 32);
    token = r.token;
  });

  await test('api rejects calls without the session token', async () => {
    const res = await fetch(base + '/api/data');
    assert.strictEqual(res.status, 401);
  });

  await test('api rejects a foreign Host header', async () => {
    const status = await new Promise((resolve, reject) => {
      const req = require('http').request(
        { host: '127.0.0.1', port: info.port, path: '/api/state', method: 'GET', headers: { Host: 'evil.example.com' } },
        (res) => { res.resume(); resolve(res.statusCode); }
      );
      req.on('error', reject);
      req.end();
    });
    assert.strictEqual(status, 421);
  });

  const authHeaders = () => ({ 'Content-Type': 'application/json', 'X-CardGen-Token': token });

  let apiBatch = null;
  await test('create a batch through the api', async () => {
    const products = await fetch(base + '/api/products', { headers: authHeaders() }).then((x) => x.json());
    const shortProduct = products.products.find((p) => p.codeType === 'short');
    const res = await fetch(base + '/api/batches', {
      method: 'POST', headers: authHeaders(),
      body: JSON.stringify({ productId: shortProduct.id, name: 'API batch', count: 5, valueMinor: 1500, currency: shortProduct.currency })
    });
    const body = await res.json();
    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.batch.count, 5);
    assert.strictEqual(Object.keys(body.codes).length, 5);
    apiBatch = body.batch;
  });

  await test('csv, xlsx, manifest and status endpoints respond', async () => {
    const csv = await fetch(base + '/api/batches/' + apiBatch.id + '/export.csv', { headers: authHeaders() });
    assert.strictEqual(csv.status, 200);
    assert.ok((await csv.text()).includes('serial,code'));
    const xlsx = await fetch(base + '/api/batches/' + apiBatch.id + '/export.xlsx', { headers: authHeaders() });
    assert.strictEqual(xlsx.status, 200);
    const buf = Buffer.from(await xlsx.arrayBuffer());
    assert.strictEqual(buf.slice(0, 2).toString(), 'PK');
    const manifest = await fetch(base + '/api/batches/' + apiBatch.id + '/manifest.json', { headers: authHeaders() }).then((x) => x.json());
    assert.strictEqual(verifyManifest(manifest).ok, true);
    const status = await fetch(base + '/api/batches/' + apiBatch.id + '/status.csv', { headers: authHeaders() });
    assert.strictEqual(status.status, 200);
  });

  await test('verify endpoint finds a real card and rejects a fake one', async () => {
    const detail = await fetch(base + '/api/batches/' + apiBatch.id, { headers: authHeaders() }).then((x) => x.json());
    const serial = Object.keys(detail.codes)[0];
    const code = detail.codes[serial];
    const found = await fetch(base + '/api/verify', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ code }) }).then((x) => x.json());
    assert.strictEqual(found.found, true);
    assert.strictEqual(found.card.serial, serial);
    const fake = await fetch(base + '/api/verify', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ code: 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA' }) }).then((x) => x.json());
    assert.strictEqual(fake.found, false);
    assert.strictEqual(fake.checksumValid, false);
  });

  await test('card status endpoint updates a card', async () => {
    const detail = await fetch(base + '/api/batches/' + apiBatch.id, { headers: authHeaders() }).then((x) => x.json());
    const serial = detail.batch.cards[0].serial;
    const res = await fetch(base + '/api/batches/' + apiBatch.id + '/card-status', {
      method: 'POST', headers: authHeaders(), body: JSON.stringify({ serial, status: 'used' })
    }).then((x) => x.json());
    assert.strictEqual(res.card.status, 'used');
  });

  await test('logs endpoint returns events and integrity passes', async () => {
    const logs = await fetch(base + '/api/logs', { headers: authHeaders() }).then((x) => x.json());
    assert.ok(logs.total > 5);
    assert.ok(logs.events.some((e) => e.action === 'batch.created'));
    const integ = await fetch(base + '/api/logs/integrity', { headers: authHeaders() }).then((x) => x.json());
    assert.strictEqual(integ.ok, true);
  });

  await test('log export returns jsonl and csv', async () => {
    const jsonl = await fetch(base + '/api/logs/export?format=jsonl', { headers: authHeaders() }).then((x) => x.text());
    assert.ok(jsonl.trim().split('\n').length >= 5);
    JSON.parse(jsonl.trim().split('\n')[0]);
    const csv = await fetch(base + '/api/logs/export?format=csv', { headers: authHeaders() }).then((x) => x.text());
    assert.ok(csv.includes('ts,seq,level'));
  });

  await test('settings and password endpoints work', async () => {
    const s = await fetch(base + '/api/settings', {
      method: 'POST', headers: authHeaders(), body: JSON.stringify({ defaultLang: 'en', autoLockMinutes: 5 })
    }).then((x) => x.json());
    assert.strictEqual(s.settings.defaultLang, 'en');
    assert.strictEqual(s.settings.autoLockMinutes, 5);
    const bad = await fetch(base + '/api/password', {
      method: 'POST', headers: authHeaders(), body: JSON.stringify({ oldPassword: 'nope', newPassword: 'Whatever123' })
    });
    assert.strictEqual(bad.status, 400);
    const good = await fetch(base + '/api/password', {
      method: 'POST', headers: authHeaders(), body: JSON.stringify({ oldPassword: 'ApiPassword1', newPassword: 'ApiPassword2' })
    });
    assert.strictEqual(good.status, 200);
  });

  await test('lock drops the session and blocks further calls', async () => {
    await fetch(base + '/api/lock', { method: 'POST', headers: authHeaders(), body: '{}' });
    const res = await fetch(base + '/api/data', { headers: authHeaders() });
    assert.strictEqual(res.status, 401);
  });

  await test('unlock with the new password works; five bad tries lock out', async () => {
    const ok = await fetch(base + '/api/unlock', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'ApiPassword2' })
    }).then((x) => x.json());
    assert.ok(ok.token);
    token = ok.token;
    await fetch(base + '/api/lock', { method: 'POST', headers: authHeaders(), body: '{}' });
    for (let i = 0; i < 5; i++) {
      await fetch(base + '/api/unlock', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'wrong' + i })
      });
    }
    const locked = await fetch(base + '/api/unlock', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'ApiPassword2' })
    });
    assert.strictEqual(locked.status, 429);
  });

  await test('static files are served with a content security policy', async () => {
    const res = await fetch(base + '/');
    assert.strictEqual(res.status, 200);
    assert.ok((res.headers.get('content-security-policy') || '').includes("default-src 'self'"));
    assert.strictEqual(res.headers.get('x-frame-options'), 'DENY');
  });

  info.server.close();

  console.log('\n' + '-'.repeat(52));
  console.log('passed: ' + passed + '   failed: ' + failed);
  if (failed) {
    failures.forEach((f) => {
      console.log('\nFAILED: ' + f.name);
      console.log(f.err && f.err.stack ? f.err.stack : f.err);
    });
    process.exit(1);
  }
}

run().catch((err) => {
  console.error('suite crashed:', err);
  process.exit(1);
});
