'use strict';
/**
 * Card code formats.
 *
 * Two formats, chosen per product (this is the rule the owner set on 2026-11-26):
 *  - SHORT  : 25 characters in 5 groups (XXXXX-XXXXX-XXXXX-XXXXX-XXXXX).
 *             24 random characters (120 bits) + 1 check character.
 *             For products verified online (the server keeps only hashes).
 *  - LONG   : signed offline code, base32 of 15 payload bytes + 64 byte
 *             Ed25519 signature = 127 characters. For products that must
 *             verify a card with no server and no internet.
 *
 * Both use Crockford base32 (no I, L, O, U) so codes can be read out loud
 * and typed without confusing 0/O, 1/I/L.
 */
const crypto = require('crypto');

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // 32 symbols
const SHORT_RANDOM_CHARS = 24;
const SHORT_TOTAL_CHARS = 25;

const LONG_VERSION = 2;
const LONG_PAYLOAD_BYTES = 15; // version(1) product(2) value(4) expiryDays(2) random(6)
const LONG_SIG_BYTES = 64;     // Ed25519 signature
const LONG_CODE_CHARS = Math.ceil((LONG_PAYLOAD_BYTES + LONG_SIG_BYTES) * 8 / 5);

function randomBytes(n) {
  return crypto.randomBytes(n);
}

/** Uniform random base32 character using rejection sampling. */
function randomSymbols(count) {
  const out = [];
  const limit = 256 - (256 % 32); // 256 is a multiple of 32, keep for clarity
  while (out.length < count) {
    const buf = randomBytes(Math.max(16, count));
    for (let i = 0; i < buf.length && out.length < count; i++) {
      if (buf[i] < limit) out.push(ALPHABET[buf[i] % 32]);
    }
  }
  return out.join('');
}

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Decodes base32. Throws on characters outside the alphabet. */
function base32Decode(str) {
  const clean = normalizeCode(str);
  const bytes = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error('invalid_character:' + ch);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** Upper case, strips spaces and dashes, maps look-alike letters to digits. */
function normalizeCode(code) {
  return String(code || '')
    .toUpperCase()
    .replace(/[\s\-_.]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/U/g, 'V');
}

/** Check character: weighted sum mod 32. Catches single wrong char and swaps. */
function checkChar(body) {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    const idx = ALPHABET.indexOf(body[i]);
    if (idx < 0) throw new Error('invalid_character');
    sum += idx * (i % 2 === 0 ? 1 : 2);
  }
  return ALPHABET[sum % 32];
}

function groupShort(code) {
  return code.match(/.{1,5}/g).join('-');
}

/** Creates one short code (ungrouped, 25 chars). */
function makeShortCode() {
  const body = randomSymbols(SHORT_RANDOM_CHARS);
  return body + checkChar(body);
}

/** True when the check character matches. Does not prove the card exists. */
function shortChecksumValid(code) {
  const clean = normalizeCode(code);
  if (clean.length !== SHORT_TOTAL_CHARS) return false;
  const body = clean.slice(0, SHORT_RANDOM_CHARS);
  for (const ch of clean) if (ALPHABET.indexOf(ch) < 0) return false;
  return checkChar(body) === clean[SHORT_RANDOM_CHARS];
}

/** 2 byte product tag derived from the product public key. */
function productTag(publicKeyDer) {
  const h = crypto.createHash('sha256').update(publicKeyDer).digest();
  return h.slice(0, 2);
}

/**
 * Creates one long signed code.
 * payload = version(1) | productTag(2) | valueMinor(4) | expiryDays(2) | random(6)
 * code    = base32(payload | ed25519_sign(payload))
 */
function makeLongCode({ privateKey, publicKeyDer, valueMinor, expiryDays }) {
  const payload = Buffer.alloc(LONG_PAYLOAD_BYTES);
  let o = 0;
  payload.writeUInt8(LONG_VERSION, o); o += 1;
  productTag(publicKeyDer).copy(payload, o); o += 2;
  payload.writeUInt32BE(Math.max(0, Math.min(0xffffffff, Math.round(valueMinor))), o); o += 4;
  payload.writeUInt16BE(Math.max(0, Math.min(0xffff, Math.round(expiryDays || 0))), o); o += 2;
  randomBytes(6).copy(payload, o);
  const sig = crypto.sign(null, payload, privateKey);
  if (sig.length !== LONG_SIG_BYTES) throw new Error('unexpected_signature_length');
  return base32Encode(Buffer.concat([payload, sig]));
}

/**
 * Verifies a long code against a product public key.
 * Returns { ok, payload, reason }.
 */
function verifyLongCode(code, publicKeyDer, publicKeyObject) {
  let raw;
  try {
    raw = base32Decode(code);
  } catch (e) {
    return { ok: false, reason: 'invalid_character' };
  }
  const expected = LONG_PAYLOAD_BYTES + LONG_SIG_BYTES;
  if (raw.length !== expected) {
    return { ok: false, reason: 'bad_length', length: raw.length, expected };
  }
  const payload = raw.slice(0, LONG_PAYLOAD_BYTES);
  const sig = raw.slice(LONG_PAYLOAD_BYTES);
  let ok = false;
  try {
    ok = crypto.verify(null, payload, publicKeyObject, sig);
  } catch (e) {
    ok = false;
  }
  if (!ok) return { ok: false, reason: 'bad_signature' };
  const version = payload.readUInt8(0);
  const tag = payload.slice(1, 3).toString('hex');
  const valueMinor = payload.readUInt32BE(3);
  const expiryDays = payload.readUInt16BE(7);
  return {
    ok: true,
    payload: {
      version,
      productTag: tag,
      valueMinor,
      expiryDays,
      matchesProduct: tag === productTag(publicKeyDer).toString('hex')
    }
  };
}

/** SHA-256 of the normalized code. Only this is stored for non-recoverable batches. */
function hashCode(code) {
  return crypto.createHash('sha256').update(normalizeCode(code)).digest('hex');
}

function last4(code) {
  const clean = normalizeCode(code);
  return clean.slice(-4);
}

/** Presentation form: short codes get dash groups, long codes stay continuous. */
function present(code, type) {
  const clean = normalizeCode(code);
  if (type === 'short') return groupShort(clean);
  return clean;
}

module.exports = {
  ALPHABET,
  SHORT_TOTAL_CHARS,
  LONG_CODE_CHARS,
  LONG_PAYLOAD_BYTES,
  normalizeCode,
  base32Encode,
  base32Decode,
  checkChar,
  groupShort,
  makeShortCode,
  shortChecksumValid,
  makeLongCode,
  verifyLongCode,
  productTag,
  hashCode,
  last4,
  present,
  randomSymbols
};
