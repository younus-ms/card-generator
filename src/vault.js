'use strict';
/**
 * Encrypted vault: products (with their signing keys), batches, cards, settings.
 * Everything lives in one file, AES-256-GCM, key derived from the operator
 * password with scrypt. There is no recovery path if the password is lost,
 * which is why the UI insists on a backup copy.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const codes = require('./codes');

const KDF = { N: 1 << 15, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const MAX_BATCH = 5000;

const CURRENCIES = ['EGP', 'USD', 'EUR', 'SAR', 'AED', 'KWD', 'QAR', 'POINTS'];

function nowIso() {
  return new Date().toISOString();
}

function b64(buf) {
  return Buffer.from(buf).toString('base64');
}

function deriveKey(password, salt) {
  return crypto.scryptSync(String(password), salt, 32, {
    N: KDF.N, r: KDF.r, p: KDF.p, maxmem: KDF.maxmem
  });
}

class VaultError extends Error {
  constructor(code, message, details) {
    super(message || code);
    this.code = code;
    this.details = details || null;
  }
}

class Vault {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'vault.enc');
    this.backupDir = path.join(dataDir, 'backups');
    this.data = null;
    this.key = null;
  }

  exists() {
    return fs.existsSync(this.file);
  }

  isUnlocked() {
    return this.data !== null;
  }

  ensureDir() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.backupDir, { recursive: true });
  }

  /* ---------------------------------------------------------------- crypto */

  encrypt(password, payload) {
    const salt = crypto.randomBytes(16);
    const key = deriveKey(password, salt);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const header = {
      format: 'cardgen-vault',
      version: 2,
      kdf: { name: 'scrypt', N: KDF.N, r: KDF.r, p: KDF.p },
      salt: b64(salt)
    };
    cipher.setAAD(Buffer.from(JSON.stringify(header)));
    const ct = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload), 'utf8')), cipher.final()]);
    return {
      ...header,
      iv: b64(iv),
      tag: b64(cipher.getAuthTag()),
      data: b64(ct)
    };
  }

  writeFile(obj) {
    this.ensureDir();
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.maybeBackup();
  }

  maybeBackup() {
    try {
      const files = fs.readdirSync(this.backupDir).filter((f) => f.endsWith('.enc')).sort();
      const last = files.length ? fs.statSync(path.join(this.backupDir, files[files.length - 1])).mtimeMs : 0;
      if (Date.now() - last < 60 * 60 * 1000) return; // at most one backup per hour
      const name = 'vault-' + new Date().toISOString().replace(/[:.]/g, '-') + '.enc';
      fs.copyFileSync(this.file, path.join(this.backupDir, name));
      const all = fs.readdirSync(this.backupDir).filter((f) => f.endsWith('.enc')).sort();
      while (all.length > 14) {
        const old = all.shift();
        fs.unlinkSync(path.join(this.backupDir, old));
      }
    } catch (e) {
      /* backups are best effort; never block a save */
    }
  }

  /* ------------------------------------------------------------ lifecycle */

  init(password, defaultLang) {
    if (this.exists()) throw new VaultError('already_initialized', 'Vault already exists');
    if (String(password || '').length < 8) throw new VaultError('weak_password', 'Password must be at least 8 characters');
    const data = {
      createdAt: nowIso(),
      settings: {
        defaultLang: defaultLang === 'en' ? 'en' : 'ar',
        autoLockMinutes: 15,
        operatorName: ''
      },
      counters: { batchSeq: 0 },
      products: [],
      batches: []
    };
    this.data = data;
    this.salt = crypto.randomBytes(16);
    this.key = deriveKey(password, this.salt);
    this.addProduct({ nameAr: 'قراءة', nameEn: "Qara'a", codeType: 'long', currency: 'EGP', prefix: 'QRA', note: 'offline dyslexia reading app' });
    this.addProduct({ nameAr: 'مدرّبي', nameEn: 'Mudarribi', codeType: 'short', currency: 'USD', prefix: 'MUD', note: 'trainers platform, server verified' });
    this.addProduct({ nameAr: 'الدعم الفني عن بعد', nameEn: 'RemoteSupport', codeType: 'short', currency: 'EGP', prefix: 'RSU', note: 'remote support, server verified' });
    this.save();
    this.passwordHash = crypto.createHash('sha256').update(String(password)).digest('hex');
    return this.publicState();
  }

  unlock(password) {
    if (!this.exists()) throw new VaultError('not_initialized', 'No vault yet');
    const file = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    const salt = Buffer.from(file.salt, 'base64');
    const key = deriveKey(password, salt);
    let plain;
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(file.iv, 'base64'));
      const header = { format: file.format, version: file.version, kdf: file.kdf, salt: file.salt };
      decipher.setAAD(Buffer.from(JSON.stringify(header)));
      decipher.setAuthTag(Buffer.from(file.tag, 'base64'));
      plain = Buffer.concat([decipher.update(Buffer.from(file.data, 'base64')), decipher.final()]);
    } catch (e) {
      throw new VaultError('bad_password', 'Wrong password');
    }
    this.data = JSON.parse(plain.toString('utf8'));
    this.key = key;
    this.salt = salt;
    this.passwordHash = crypto.createHash('sha256').update(String(password)).digest('hex');
    return this.publicState();
  }

  lock() {
    this.data = null;
    this.key = null;
    this.salt = null;
    this.passwordHash = null;
  }

  save() {
    if (!this.data) throw new VaultError('locked', 'Vault is locked');
    // Re-encrypt with the same key material and the same KDF salt.
    const iv = crypto.randomBytes(12);
    const header = {
      format: 'cardgen-vault',
      version: 2,
      kdf: { name: 'scrypt', N: KDF.N, r: KDF.r, p: KDF.p },
      salt: b64(this.salt)
    };
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(JSON.stringify(header)));
    const ct = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(this.data), 'utf8')), cipher.final()]);
    this.writeFile({
      ...header,
      iv: b64(iv),
      tag: b64(cipher.getAuthTag()),
      data: b64(ct)
    });
  }

  changePassword(oldPassword, newPassword) {
    if (!this.data) throw new VaultError('locked', 'Vault is locked');
    if (String(newPassword || '').length < 8) throw new VaultError('weak_password', 'Password must be at least 8 characters');
    this.unlock(oldPassword); // throws bad_password if wrong
    const salt = crypto.randomBytes(16);
    this.key = deriveKey(newPassword, salt);
    this.writeWithFreshSalt(salt, newPassword);
  }

  writeWithFreshSalt(salt, password) {
    const iv = crypto.randomBytes(12);
    const header = {
      format: 'cardgen-vault',
      version: 2,
      kdf: { name: 'scrypt', N: KDF.N, r: KDF.r, p: KDF.p },
      salt: b64(salt)
    };
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(JSON.stringify(header)));
    const ct = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(this.data), 'utf8')), cipher.final()]);
    this.writeFile({ ...header, iv: b64(iv), tag: b64(cipher.getAuthTag()), data: b64(ct) });
    this.passwordHash = crypto.createHash('sha256').update(String(password)).digest('hex');
  }

  /* -------------------------------------------------------------- products */

  requireUnlocked() {
    if (!this.data) throw new VaultError('locked', 'Vault is locked');
  }

  products() {
    this.requireUnlocked();
    return this.data.products;
  }

  getProduct(id) {
    this.requireUnlocked();
    const p = this.data.products.find((x) => x.id === id);
    if (!p) throw new VaultError('product_not_found', 'Product not found');
    return p;
  }

  addProduct({ nameAr, nameEn, codeType, currency, prefix, note }) {
    this.requireUnlocked();
    const ar = String(nameAr || '').trim();
    const en = String(nameEn || '').trim();
    if (!ar && !en) throw new VaultError('invalid_name', 'Product name is required');
    if (codeType !== 'short' && codeType !== 'long') throw new VaultError('invalid_code_type', 'Code type must be short or long');
    const cur = CURRENCIES.includes(String(currency || '').toUpperCase()) ? String(currency).toUpperCase() : 'EGP';
    let pre = String(prefix || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
    if (pre.length < 2) pre = (en || ar).replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase() || 'GEN';
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const privDer = privateKey.export({ type: 'pkcs8', format: 'der' });
    const pubDer = publicKey.export({ type: 'spki', format: 'der' });
    const product = {
      id: 'p' + crypto.randomBytes(4).toString('hex'),
      nameAr: ar || en,
      nameEn: en || ar,
      codeType,
      currency: cur,
      prefix: pre,
      note: note || '',
      privateKey: b64(privDer),
      publicKey: b64(pubDer),
      fingerprint: crypto.createHash('sha256').update(pubDer).digest('hex').slice(0, 32),
      createdAt: nowIso(),
      keyRotatedAt: null,
      active: true
    };
    this.data.products.push(product);
    this.save();
    return product;
  }

  rotateKey(productId) {
    this.requireUnlocked();
    const p = this.getProduct(productId);
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    p.privateKey = b64(privateKey.export({ type: 'pkcs8', format: 'der' }));
    p.publicKey = b64(publicKey.export({ type: 'spki', format: 'der' }));
    p.fingerprint = crypto.createHash('sha256').update(Buffer.from(p.publicKey, 'base64')).digest('hex').slice(0, 32);
    p.keyRotatedAt = nowIso();
    this.save();
    return p;
  }

  privateKeyObject(product) {
    return crypto.createPrivateKey({ key: Buffer.from(product.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
  }

  publicKeyObject(product) {
    return crypto.createPublicKey({ key: Buffer.from(product.publicKey, 'base64'), format: 'der', type: 'spki' });
  }

  /* --------------------------------------------------------------- batches */

  batches() {
    this.requireUnlocked();
    return this.data.batches;
  }

  getBatch(id) {
    this.requireUnlocked();
    const b = this.data.batches.find((x) => x.id === id);
    if (!b) throw new VaultError('batch_not_found', 'Batch not found');
    return b;
  }

  allCardHashes(productId) {
    const set = new Set();
    for (const b of this.data.batches) {
      if (productId && b.productId !== productId) continue;
      for (const c of b.cards) set.add(c.hash);
    }
    return set;
  }

  createBatch(opts) {
    this.requireUnlocked();
    const product = this.getProduct(opts.productId);
    const count = parseInt(opts.count, 10);
    if (!Number.isFinite(count) || count < 1 || count > MAX_BATCH) {
      throw new VaultError('invalid_count', 'Count must be between 1 and ' + MAX_BATCH);
    }
    const valueMinor = Math.round(Number(opts.valueMinor));
    if (!Number.isFinite(valueMinor) || valueMinor <= 0) throw new VaultError('invalid_value', 'Value must be greater than zero');
    const currency = CURRENCIES.includes(String(opts.currency || product.currency).toUpperCase())
      ? String(opts.currency || product.currency).toUpperCase()
      : product.currency;
    let expiryDate = null;
    if (opts.expiryDate) {
      const d = new Date(opts.expiryDate + 'T23:59:59');
      if (isNaN(d.getTime())) throw new VaultError('invalid_expiry', 'Invalid expiry date');
      if (d.getTime() < Date.now()) throw new VaultError('expiry_in_past', 'Expiry date is in the past');
      expiryDate = opts.expiryDate;
    }
    const expiryDays = expiryDate
      ? Math.ceil((new Date(expiryDate + 'T23:59:59').getTime() - Date.now()) / 86400000)
      : 0;

    this.data.counters.batchSeq = (this.data.counters.batchSeq || 0) + 1;
    const seq = this.data.counters.batchSeq;
    const batchId = 'b' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex');
    const seen = this.allCardHashes(product.id);
    const privKey = product.codeType === 'long' ? this.privateKeyObject(product) : null;
    const pubDer = Buffer.from(product.publicKey, 'base64');

    const cards = [];
    const issued = [];
    for (let i = 0; i < count; i++) {
      let code = null;
      let hash = null;
      for (let attempt = 0; attempt < 8; attempt++) {
        code = product.codeType === 'long'
          ? codes.makeLongCode({ privateKey: privKey, publicKeyDer: pubDer, valueMinor, expiryDays })
          : codes.makeShortCode();
        hash = codes.hashCode(code);
        if (!seen.has(hash)) break;
        code = null;
      }
      if (!code) throw new VaultError('generation_failed', 'Could not generate a unique code');
      seen.add(hash);
      const card = {
        serial: product.prefix + '-' + String(seq).padStart(4, '0') + '-' + String(i + 1).padStart(5, '0'),
        hash,
        last4: codes.last4(code),
        status: 'active',
        usedAt: null,
        usedNote: null
      };
      if (opts.storeCodes) card.code = code;
      cards.push(card);
      issued.push({ serial: card.serial, code });
    }

    const batch = {
      id: batchId,
      seq,
      productId: product.id,
      productNameAr: product.nameAr,
      productNameEn: product.nameEn,
      codeType: product.codeType,
      prefix: product.prefix,
      keyFingerprint: product.fingerprint,
      name: String(opts.name || ('Batch ' + seq)).trim().slice(0, 120),
      valueMinor,
      currency,
      count,
      expiryDate,
      createdAt: nowIso(),
      createdBy: opts.createdBy || 'operator',
      note: String(opts.note || '').slice(0, 500),
      storeCodes: !!opts.storeCodes,
      cards
    };
    this.data.batches.push(batch);
    this.save();
    // plaintext codes are returned to the caller only; the batch keeps them
    // only when storeCodes was requested.
    return {
      batch,
      plaintext: issued.map((i) => ({ serial: i.serial, code: codes.present(i.code, product.codeType), raw: i.code })),
      codesBySerial: Object.fromEntries(issued.map((i) => [i.serial, i.code]))
    };
  }

  setCardStatus(batchId, serial, status, note) {
    this.requireUnlocked();
    if (!['active', 'used', 'void'].includes(status)) throw new VaultError('invalid_status', 'Invalid status');
    const batch = this.getBatch(batchId);
    const card = batch.cards.find((c) => c.serial === serial);
    if (!card) throw new VaultError('card_not_found', 'Card not found');
    card.status = status;
    card.usedAt = status === 'used' ? nowIso() : null;
    card.usedNote = note || null;
    this.save();
    return card;
  }

  findCardByHash(hash) {
    this.requireUnlocked();
    for (const b of this.data.batches) {
      for (const c of b.cards) if (c.hash === hash) return { batch: b, card: c };
    }
    return null;
  }

  findCardByCode(code) {
    this.requireUnlocked();
    const hash = codes.hashCode(code);
    const hit = this.findCardByHash(hash);
    if (hit) return hit;
    // Codes are normalized before hashing, so a retyped code still matches.
    return null;
  }

  /* -------------------------------------------------------------- settings */

  settings() {
    this.requireUnlocked();
    return this.data.settings;
  }

  updateSettings(patch) {
    this.requireUnlocked();
    const s = this.data.settings;
    if (patch.defaultLang === 'ar' || patch.defaultLang === 'en') s.defaultLang = patch.defaultLang;
    if (patch.autoLockMinutes !== undefined) {
      const m = parseInt(patch.autoLockMinutes, 10);
      if (Number.isFinite(m) && m >= 1 && m <= 240) s.autoLockMinutes = m;
    }
    if (typeof patch.operatorName === 'string') s.operatorName = patch.operatorName.slice(0, 80);
    this.save();
    return s;
  }

  /** Public (non-secret) view of the vault, safe to send to the browser. */
  publicState() {
    const s = this.data ? this.data.settings : null;
    return {
      unlocked: this.isUnlocked(),
      settings: s,
      products: this.data
        ? this.data.products.map((p) => ({
            id: p.id,
            nameAr: p.nameAr,
            nameEn: p.nameEn,
            codeType: p.codeType,
            currency: p.currency,
            prefix: p.prefix,
            publicKey: p.publicKey,
            fingerprint: p.fingerprint,
            createdAt: p.createdAt,
            keyRotatedAt: p.keyRotatedAt,
            active: p.active,
            note: p.note
          }))
        : [],
      batches: this.data
        ? this.data.batches.map((b) => ({
            id: b.id,
            seq: b.seq,
            productId: b.productId,
            productNameAr: b.productNameAr,
            productNameEn: b.productNameEn,
            codeType: b.codeType,
            prefix: b.prefix,
            name: b.name,
            valueMinor: b.valueMinor,
            currency: b.currency,
            count: b.count,
            expiryDate: b.expiryDate,
            createdAt: b.createdAt,
            note: b.note,
            storeCodes: b.storeCodes,
            active: b.cards.filter((c) => c.status === 'active').length,
            used: b.cards.filter((c) => c.status === 'used').length,
            void: b.cards.filter((c) => c.status === 'void').length
          }))
        : []
    };
  }

  stats() {
    this.requireUnlocked();
    let cards = 0;
    let used = 0;
    for (const b of this.data.batches) {
      cards += b.cards.length;
      used += b.cards.filter((c) => c.status === 'used').length;
    }
    return { batches: this.data.batches.length, cards, used, products: this.data.products.length };
  }
}

module.exports = { Vault, VaultError, CURRENCIES, MAX_BATCH };
