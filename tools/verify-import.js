#!/usr/bin/env node
'use strict';
/**
 * Verifies a CardGen import file (manifest.json) exactly the way a product app
 * must: recompute the cards digest, then check the Ed25519 signature.
 *
 *   node tools/verify-import.js path/to/import.json
 *   node tools/verify-import.js path/to/import.json --serials
 */
const fs = require('fs');
const crypto = require('crypto');

function verifyManifest(m) {
  const digest = crypto.createHash('sha256')
    .update(m.cards.map((c) => c.serial + ':' + c.hash).join('\n'), 'utf8')
    .digest('hex');
  if (digest !== m.cardsDigest) return { ok: false, reason: 'cards_modified' };
  const signed = [
    'cardgen-batch-v2',
    m.batch.id,
    m.product.prefix,
    m.product.codeType,
    m.product.publicKey,
    String(m.batch.valueMinor),
    m.batch.currency,
    m.batch.expiryDate || '',
    String(m.batch.count),
    m.batch.createdAt,
    digest
  ].join('\n');
  let key;
  try {
    key = crypto.createPublicKey({ key: Buffer.from(m.product.publicKey, 'base64'), format: 'der', type: 'spki' });
  } catch (e) {
    return { ok: false, reason: 'bad_public_key' };
  }
  const ok = crypto.verify(null, Buffer.from(signed, 'utf8'), key, Buffer.from(m.signature, 'base64'));
  return ok ? { ok: true } : { ok: false, reason: 'bad_signature' };
}

function main() {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: node tools/verify-import.js <import.json> [--serials]');
    process.exit(2);
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.error('cannot read/parse the file:', e.message);
    process.exit(2);
  }
  if (manifest.format !== 'cardgen-batch') {
    console.error('not a CardGen import file (format =', manifest.format, ')');
    process.exit(2);
  }
  const res = verifyManifest(manifest);
  console.log('file        :', file);
  console.log('product     :', manifest.product.nameEn, '/', manifest.product.nameAr, '(' + manifest.product.prefix + ')');
  console.log('code type   :', manifest.product.codeType);
  console.log('batch       :', manifest.batch.name, '| cards:', manifest.batch.count);
  console.log('value       :', (manifest.batch.valueMinor / 100).toFixed(2), manifest.batch.currency);
  console.log('expiry      :', manifest.batch.expiryDate || 'no expiry');
  console.log('fingerprint :', manifest.product.fingerprint);
  console.log('signature   :', res.ok ? 'VALID' : 'INVALID (' + res.reason + ')');
  if (res.ok && process.argv.indexOf('--serials') >= 0) {
    manifest.cards.forEach((c) => console.log('  ' + c.serial + '  ' + c.status + '  ' + c.last4));
  }
  process.exit(res.ok ? 0 : 1);
}

if (require.main === module) main();
module.exports = { verifyManifest };
