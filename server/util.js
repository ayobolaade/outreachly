import { createHmac, timingSafeEqual } from 'node:crypto';

/** Normalise a Nigerian or international phone number to digits with country code, or null. */
export function normalizePhone(raw) {
  if (raw == null) return null;
  let d = String(raw).replace(/[^\d]/g, '');
  if (/^0\d{10}$/.test(d)) d = '234' + d.slice(1);
  else if (/^\d{10}$/.test(d) && /^[789]/.test(d)) d = '234' + d;
  return /^\d{11,15}$/.test(d) ? d : null;
}

export function normalizeEmail(raw) {
  if (raw == null) return null;
  const e = String(raw).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 254 ? e : null;
}

export function firstName(name) {
  return String(name ?? '').trim().split(/\s+/)[0] || 'there';
}

export function parseCsv(text) {
  const rows = [];
  let row = [], cur = '', q = false;
  const push = () => { row.push(cur); cur = ''; if (row.some((c) => c.trim() !== '')) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; push(); }
    else cur += ch;
  }
  push();
  return rows;
}

export function signToken(payload, secret) {
  const b = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return b + '.' + createHmac('sha256', secret).update(b).digest('base64url');
}

export function verifyToken(token, secret, now = Date.now) {
  if (typeof token !== 'string') return null;
  const [b, s] = token.split('.');
  if (!b || !s) return null;
  const expected = Buffer.from(createHmac('sha256', secret).update(b).digest('base64url'));
  const given = Buffer.from(s);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(b, 'base64url').toString());
    return p.exp > now() ? p : null;
  } catch { return null; }
}

export function localDate(ms, tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

export function localHour(ms, tz) {
  const h = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date(ms));
  return Number(h);
}

export const between = (rng, lo, hi) => lo + rng() * (hi - lo);
