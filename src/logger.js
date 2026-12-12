'use strict';
/**
 * Detailed, tamper-evident event log.
 * One JSONL file per day under data/logs. Every line carries the hash of the
 * previous line, so deleting or editing a line breaks the chain and the
 * built-in integrity check reports it.
 *
 * Privacy rule: card codes, passwords and key material are never written here.
 * Only serials, the last 4 characters, counts and metadata.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const GENESIS = '0'.repeat(64);

function sha256(s) {
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex');
}

function dayFile(date) {
  const d = date || new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return 'events-' + y + '-' + m + '-' + day + '.jsonl';
}

class EventLog {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'logs');
    fs.mkdirSync(this.dir, { recursive: true });
    this.seq = 0;
    this.prev = GENESIS;
    this.loadTail();
  }

  loadTail() {
    const files = this.files();
    if (!files.length) return;
    const last = path.join(this.dir, files[files.length - 1]);
    const lines = fs.readFileSync(last, 'utf8').split('\n').filter(Boolean);
    if (!lines.length) return;
    try {
      const obj = JSON.parse(lines[lines.length - 1]);
      this.seq = obj.seq || 0;
      this.prev = obj.hash || GENESIS;
    } catch (e) {
      /* corrupt tail: chain check will report it */
    }
  }

  files() {
    return fs.readdirSync(this.dir).filter((f) => /^events-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
  }

  static lineHash(prev, ev) {
    return sha256(prev + '|' + JSON.stringify([ev.ts, ev.seq, ev.level, ev.category, ev.action, ev.actor, ev.details || {}]));
  }

  append({ level, category, action, actor, details }) {
    const ev = {
      ts: new Date().toISOString(),
      seq: ++this.seq,
      level: level || 'info',
      category: category || 'general',
      action: action || 'event',
      actor: actor || 'operator',
      details: details || {}
    };
    const hash = EventLog.lineHash(this.prev, ev);
    const line = JSON.stringify({ ...ev, prev: this.prev, hash });
    fs.appendFileSync(path.join(this.dir, dayFile()), line + '\n', { mode: 0o600 });
    this.prev = hash;
    return { ...ev, hash };
  }

  readAll() {
    const out = [];
    for (const f of this.files()) {
      const content = fs.readFileSync(path.join(this.dir, f), 'utf8');
      for (const line of content.split('\n')) {
        if (!line.trim()) continue;
        try {
          out.push(JSON.parse(line));
        } catch (e) {
          out.push({ corrupt: true, file: f, line });
        }
      }
    }
    return out;
  }

  query({ from, to, level, category, q, limit } = {}) {
    const fromTs = from ? new Date(from + 'T00:00:00').getTime() : null;
    const toTs = to ? new Date(to + 'T23:59:59.999').getTime() : null;
    const needle = (q || '').toLowerCase();
    let events = this.readAll().filter((e) => {
      if (e.corrupt) return true;
      const t = new Date(e.ts).getTime();
      if (fromTs !== null && t < fromTs) return false;
      if (toTs !== null && t > toTs) return false;
      if (level && level !== 'all' && e.level !== level) return false;
      if (category && category !== 'all' && e.category !== category) return false;
      if (needle) {
        const hay = (e.action + ' ' + e.category + ' ' + e.actor + ' ' + JSON.stringify(e.details || {})).toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
    events.reverse(); // newest first
    const total = events.length;
    if (limit) events = events.slice(0, parseInt(limit, 10));
    return { total, events };
  }

  /** Recomputes the whole chain. Returns {ok, checked, brokenAt}. */
  verify() {
    let prev = GENESIS;
    let checked = 0;
    for (const f of this.files()) {
      const lines = fs.readFileSync(path.join(this.dir, f), 'utf8').split('\n').filter(Boolean);
      for (let i = 0; i < lines.length; i++) {
        let ev;
        try {
          ev = JSON.parse(lines[i]);
        } catch (e) {
          return { ok: false, checked, brokenAt: { file: f, line: i + 1, reason: 'unreadable_line' } };
        }
        const expected = EventLog.lineHash(prev, ev);
        if (ev.prev !== prev) {
          return { ok: false, checked, brokenAt: { file: f, line: i + 1, reason: 'previous_hash_mismatch', seq: ev.seq } };
        }
        if (ev.hash !== expected) {
          return { ok: false, checked, brokenAt: { file: f, line: i + 1, reason: 'line_hash_mismatch', seq: ev.seq } };
        }
        prev = ev.hash;
        checked++;
      }
    }
    return { ok: true, checked, brokenAt: null };
  }

  static toCsv(events) {
    const cols = ['ts', 'seq', 'level', 'category', 'action', 'actor', 'details', 'prev', 'hash'];
    const esc = (v) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const rows = [cols.join(',')];
    for (const e of events) {
      rows.push(cols.map((c) => esc(c === 'details' ? JSON.stringify(e.details || {}) : e[c])).join(','));
    }
    return '\ufeff' + rows.join('\r\n') + '\r\n';
  }

  static toJsonl(events) {
    return events.map((e) => JSON.stringify(e)).join('\n') + '\n';
  }
}

module.exports = { EventLog, GENESIS };
