'use strict';
/**
 * Batch exports: CSV, Excel (.xlsx), a signed import manifest for the apps that
 * accept cards, and a card-status file.
 */
const crypto = require('crypto');
const codes = require('./codes');
const { buildXlsx } = require('./xlsx');

function money(valueMinor) {
  return (Number(valueMinor || 0) / 100).toFixed(2);
}

function csvEscape(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function toCsv(columns, rows) {
  const lines = [columns.join(',')];
  for (const r of rows) lines.push(r.map(csvEscape).join(','));
  // BOM so Excel shows Arabic correctly
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

const STATUS_AR = { active: 'نشط', used: 'مستخدم', void: 'ملغي' };

/**
 * @param batch  batch record
 * @param codesBySerial  map serial -> raw code (only for codes available now)
 */
function cardsCsv(batch, codesBySerial) {
  const columns = ['serial', 'code', 'value', 'currency', 'expiry', 'status', 'product_en', 'product_ar', 'batch', 'created_at'];
  const rows = batch.cards.map((c) => [
    c.serial,
    codesBySerial[c.serial] ? codes.present(codesBySerial[c.serial], batch.codeType) : '',
    money(batch.valueMinor),
    batch.currency,
    batch.expiryDate || '',
    c.status,
    batch.productNameEn,
    batch.productNameAr,
    batch.name,
    batch.createdAt
  ]);
  return toCsv(columns, rows);
}

function statusCsv(batch) {
  const columns = ['serial', 'last4', 'value', 'currency', 'expiry', 'status', 'used_at', 'note', 'batch'];
  const rows = batch.cards.map((c) => [
    c.serial, c.last4, money(batch.valueMinor), batch.currency, batch.expiryDate || '',
    c.status, c.usedAt || '', c.usedNote || '', batch.name
  ]);
  return toCsv(columns, rows);
}

function cardsXlsx(batch, codesBySerial) {
  const cardRows = batch.cards.map((c) => [
    c.serial,
    codesBySerial[c.serial] ? codes.present(codesBySerial[c.serial], batch.codeType) : '',
    Number(money(batch.valueMinor)),
    batch.currency,
    batch.expiryDate || '',
    c.status,
    c.last4
  ]);
  const info = [
    ['Batch', batch.name],
    ['Batch id', batch.id],
    ['Product (EN)', batch.productNameEn],
    ['Product (AR)', batch.productNameAr],
    ['Code type', batch.codeType],
    ['Value', money(batch.valueMinor)],
    ['Currency', batch.currency],
    ['Cards', batch.count],
    ['Expiry', batch.expiryDate || 'no expiry'],
    ['Created', batch.createdAt],
    ['Key fingerprint', batch.keyFingerprint || ''],
    ['Codes stored in vault', batch.storeCodes ? 'yes' : 'no']
  ];
  return buildXlsx([
    {
      name: 'Cards',
      columns: [
        { header: 'Serial', width: 20 },
        { header: 'Code', width: 34 },
        { header: 'Value', width: 10 },
        { header: 'Currency', width: 9 },
        { header: 'Expiry', width: 12 },
        { header: 'Status', width: 10 },
        { header: 'Last 4', width: 8 }
      ],
      rows: cardRows
    },
    {
      name: 'Batch',
      columns: [{ header: 'Field', width: 22 }, { header: 'Value', width: 40 }],
      rows: info
    }
  ]);
}

/**
 * Signed import file consumed by the product apps.
 * It carries hashes only, never usable codes, plus an Ed25519 signature so an
 * app can reject an edited file.
 *
 * Signed string (UTF-8, '\n' separators):
 *   cardgen-batch-v2
 *   <batchId> <prefix> <codeType> <publicKey> <valueMinor> <currency>
 *   <expiryDate> <count> <createdAt> <cardsDigest>
 * cardsDigest = sha256( cards.map(c => serial + ':' + hash).join('\n') )
 */
function manifestForBatch(batch, product, privateKeyObject) {
  const cards = batch.cards.map((c) => ({ serial: c.serial, hash: c.hash, last4: c.last4, status: c.status }));
  const cardsDigest = crypto.createHash('sha256')
    .update(cards.map((c) => c.serial + ':' + c.hash).join('\n'), 'utf8')
    .digest('hex');
  const signed = [
    'cardgen-batch-v2',
    batch.id,
    batch.prefix,
    batch.codeType,
    product.publicKey,
    String(batch.valueMinor),
    batch.currency,
    batch.expiryDate || '',
    String(batch.count),
    batch.createdAt,
    cardsDigest
  ].join('\n');
  const signature = crypto.sign(null, Buffer.from(signed, 'utf8'), privateKeyObject).toString('base64');
  return {
    format: 'cardgen-batch',
    version: 2,
    product: {
      nameEn: product.nameEn,
      nameAr: product.nameAr,
      prefix: product.prefix,
      codeType: product.codeType,
      currency: product.currency,
      publicKey: product.publicKey,
      fingerprint: product.fingerprint
    },
    batch: {
      id: batch.id,
      name: batch.name,
      valueMinor: batch.valueMinor,
      currency: batch.currency,
      expiryDate: batch.expiryDate,
      count: batch.count,
      createdAt: batch.createdAt
    },
    cards,
    cardsDigest,
    signature
  };
}

/** Verifies a manifest exactly the way a product app should. Used by tests. */
function verifyManifest(manifest) {
  const cardsDigest = crypto.createHash('sha256')
    .update(manifest.cards.map((c) => c.serial + ':' + c.hash).join('\n'), 'utf8')
    .digest('hex');
  if (cardsDigest !== manifest.cardsDigest) return { ok: false, reason: 'cards_modified' };
  const signed = [
    'cardgen-batch-v2',
    manifest.batch.id,
    manifest.product.prefix,
    manifest.product.codeType,
    manifest.product.publicKey,
    String(manifest.batch.valueMinor),
    manifest.batch.currency,
    manifest.batch.expiryDate || '',
    String(manifest.batch.count),
    manifest.batch.createdAt,
    cardsDigest
  ].join('\n');
  const key = crypto.createPublicKey({ key: Buffer.from(manifest.product.publicKey, 'base64'), format: 'der', type: 'spki' });
  const ok = crypto.verify(null, Buffer.from(signed, 'utf8'), key, Buffer.from(manifest.signature, 'base64'));
  return ok ? { ok: true } : { ok: false, reason: 'bad_signature' };
}

module.exports = { cardsCsv, statusCsv, cardsXlsx, manifestForBatch, verifyManifest, money, toCsv, STATUS_AR };
