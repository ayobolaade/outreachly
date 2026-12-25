import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { DEFAULTS, effectiveSettings } from './limits.js';
import { migrateEmail } from './email/schema.js';

const SCHEMA = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS admin_emails (email TEXT PRIMARY KEY, added_by TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, blurb TEXT NOT NULL DEFAULT '', price_ngn INTEGER NOT NULL DEFAULT 0,
  period TEXT NOT NULL DEFAULT 'month', features TEXT NOT NULL DEFAULT '[]', popular INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0, updated_by TEXT, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS groups (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS auto_replies (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), keyword TEXT NOT NULL, reply TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS license_keys (
  id INTEGER PRIMARY KEY, code_hash TEXT UNIQUE NOT NULL, hint TEXT NOT NULL, plan_id INTEGER, days INTEGER NOT NULL,
  email TEXT, status TEXT NOT NULL DEFAULT 'unused', created_by TEXT, created_at INTEGER NOT NULL,
  emailed_at INTEGER, email_error TEXT, redeemed_by INTEGER, redeemed_at INTEGER);
CREATE TABLE IF NOT EXISTS user_settings (user_id INTEGER PRIMARY KEY REFERENCES users(id), json TEXT NOT NULL);
-- A customer paying for their own plan, as opposed to an admin-issued access key or a direct
-- admin onboard. One row per attempted payment, 'pending' until Paystack confirms it; the user's
-- plan/expiry only ever changes once a row here reaches 'paid', and amount is re-checked against
-- what Paystack actually reports before that happens, never trusted from the browser alone.
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, reference TEXT UNIQUE NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id),
  plan_id INTEGER NOT NULL REFERENCES plans(id), period TEXT NOT NULL CHECK (period IN ('month','year')),
  amount_ngn INTEGER NOT NULL, method TEXT NOT NULL DEFAULT 'card', status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL, paid_at INTEGER);
-- WhatsApp and email contacts are two separate address books, never one shared record: a person
-- imported for WhatsApp and the same person imported for email become two distinct rows, each with
-- only the one field (phone or email) its channel uses. "channel" says which book a row belongs to.
CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL DEFAULT '', phone TEXT, email TEXT,
  channel TEXT NOT NULL DEFAULT 'whatsapp' CHECK (channel IN ('whatsapp','email')),
  opted_in INTEGER NOT NULL DEFAULT 0, consent_source TEXT, consent_at INTEGER,
  opted_out_at INTEGER, unsub_token TEXT UNIQUE NOT NULL, created_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS contacts_user_phone ON contacts(user_id, phone) WHERE phone IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS contacts_user_email ON contacts(user_id, email) WHERE email IS NOT NULL;
CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL, channel TEXT NOT NULL CHECK (channel IN ('whatsapp','email')),
  subject TEXT, body TEXT NOT NULL, template TEXT, use_name INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft', pause_reason TEXT,
  next_send_at INTEGER, pause_until INTEGER, batch_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, launched_at INTEGER);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, campaign_id INTEGER NOT NULL REFERENCES campaigns(id),
  contact_id INTEGER NOT NULL REFERENCES contacts(id), user_id INTEGER NOT NULL,
  channel TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', error TEXT, provider_id TEXT,
  sent_at INTEGER, sent_day TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS messages_campaign ON messages(campaign_id, status);
CREATE INDEX IF NOT EXISTS messages_user_day ON messages(user_id, channel, status, sent_day);
CREATE INDEX IF NOT EXISTS messages_provider ON messages(provider_id);
CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY, label TEXT NOT NULL, key_hash TEXT UNIQUE NOT NULL, hint TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id), scopes TEXT NOT NULL DEFAULT 'email:send',
  status TEXT NOT NULL DEFAULT 'active', created_by TEXT, created_at INTEGER NOT NULL,
  last_used_at INTEGER, revoked_at INTEGER);
CREATE TABLE IF NOT EXISTS api_sends (
  id INTEGER PRIMARY KEY, api_key_id INTEGER NOT NULL REFERENCES api_keys(id), user_id INTEGER NOT NULL,
  to_email TEXT NOT NULL, status TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL, sent_day TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS api_sends_user_day ON api_sends(user_id, sent_day);
`;

export function openDb(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  const cols = db.prepare('PRAGMA table_info(plans)').all().map((c) => c.name);
  if (!cols.includes('annual_price_ngn')) db.exec('ALTER TABLE plans ADD COLUMN annual_price_ngn INTEGER');
  const has = (t, c) => db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c);
  if (!has('contacts', 'group_id')) db.exec('ALTER TABLE contacts ADD COLUMN group_id INTEGER');
  if (!has('campaigns', 'group_id')) db.exec('ALTER TABLE campaigns ADD COLUMN group_id INTEGER');
  if (!has('users', 'whatsapp_until')) db.exec('ALTER TABLE users ADD COLUMN whatsapp_until INTEGER');
  if (!has('users', 'email_until')) db.exec('ALTER TABLE users ADD COLUMN email_until INTEGER');
  if (!has('license_keys', 'channels')) db.exec("ALTER TABLE license_keys ADD COLUMN channels TEXT NOT NULL DEFAULT 'whatsapp,email'");
  if (!has('license_keys', 'source')) db.exec("ALTER TABLE license_keys ADD COLUMN source TEXT NOT NULL DEFAULT 'generated'");
  if (!has('users', 'plan_id')) db.exec('ALTER TABLE users ADD COLUMN plan_id INTEGER');
  if (!has('users', 'plan_expires_at')) db.exec('ALTER TABLE users ADD COLUMN plan_expires_at INTEGER');
  if (!has('messages', 'body')) db.exec('ALTER TABLE messages ADD COLUMN body TEXT');
  if (!has('campaigns', 'kind')) db.exec("ALTER TABLE campaigns ADD COLUMN kind TEXT NOT NULL DEFAULT 'broadcast'");
  if (!cols.includes('custom')) db.exec('ALTER TABLE plans ADD COLUMN custom INTEGER NOT NULL DEFAULT 0');
  if (!has('campaigns', 'variants')) db.exec("ALTER TABLE campaigns ADD COLUMN variants TEXT NOT NULL DEFAULT '[]'");
  if (!has('campaigns', 'media_url')) db.exec('ALTER TABLE campaigns ADD COLUMN media_url TEXT');
  if (!has('campaigns', 'media_type')) db.exec('ALTER TABLE campaigns ADD COLUMN media_type TEXT');
  if (!has('campaigns', 'media_caption')) db.exec('ALTER TABLE campaigns ADD COLUMN media_caption TEXT');
  if (!has('campaigns', 'poll_options')) db.exec("ALTER TABLE campaigns ADD COLUMN poll_options TEXT NOT NULL DEFAULT '[]'");
  if (!has('campaigns', 'scheduled_at')) db.exec('ALTER TABLE campaigns ADD COLUMN scheduled_at INTEGER');
  if (!has('contacts', 'wa_blocked')) db.exec('ALTER TABLE contacts ADD COLUMN wa_blocked INTEGER NOT NULL DEFAULT 0');
  // A customer who signs in with Google gives us only their name and email. Phone and business
  // name are asked for once, right after their first sign-in, so admin has a way to reach them
  // outside the app and knows which business each account belongs to.
  if (!has('users', 'phone')) db.exec('ALTER TABLE users ADD COLUMN phone TEXT');
  if (!has('users', 'business_name')) db.exec('ALTER TABLE users ADD COLUMN business_name TEXT');
  migrateEmail(db);
  if (!has('contacts', 'channel')) splitContactsByChannel(db);
  return db;
}

/**
 * One-time migration: contacts used to be one shared record per person, with phone for WhatsApp and
 * email for email sitting on the same row. Splitting them into two address books means a contact who
 * had both becomes two rows — this runs once, the moment the "channel" column is first added, to turn
 * existing shared rows into that shape without losing anyone or any history (messages still point at
 * whichever contact row they were actually sent to, by id, so this never touches past sends).
 */
function splitContactsByChannel(db) {
  db.exec("ALTER TABLE contacts ADD COLUMN channel TEXT NOT NULL DEFAULT 'whatsapp'");
  db.exec("UPDATE contacts SET channel = 'email' WHERE phone IS NULL AND email IS NOT NULL");
  const dual = db.prepare('SELECT * FROM contacts WHERE phone IS NOT NULL AND email IS NOT NULL').all();
  if (!dual.length) return;
  const cols = ['user_id', 'name', 'email', 'opted_in', 'consent_source', 'consent_at', 'opted_out_at', 'unsub_token', 'created_at', 'group_id', 'company', 'tags', 'custom', 'birthday', 'anniversary', 'email_status', 'email_verified_at', 'source'];
  const ins = db.prepare(`INSERT INTO contacts (${cols.join(', ')}, channel) VALUES (${cols.map(() => '?').join(', ')}, 'email')`);
  const clearEmail = db.prepare("UPDATE contacts SET email = NULL, email_status = NULL, email_verified_at = NULL WHERE id = ?");
  for (const c of dual) {
    clearEmail.run(c.id); // free up the (user_id, email) slot before inserting the split-off row
    ins.run(...cols.map((k) => (k === 'unsub_token' ? randomBytes(16).toString('hex') : c[k])));
  }
}

export function tx(db, fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export function getSettings(db, userId) {
  const row = db.prepare('SELECT json FROM user_settings WHERE user_id = ?').get(userId);
  let o = {};
  try { o = row ? JSON.parse(row.json) : {}; } catch { /* ignore corrupt */ }
  return effectiveSettings({ ...DEFAULTS, ...o });
}

export function seedAdmins(db, emails, now = Date.now()) {
  const ins = db.prepare("INSERT OR IGNORE INTO admin_emails (email, added_by, created_at) VALUES (?, 'system', ?)");
  for (const e of emails) { const v = String(e).trim().toLowerCase(); if (v) ins.run(v, now); }
}

/** Starting plans taken from the supplied prototype, priced in naira. Admins edit or deactivate them in the Admin console. */
export function seedPlans(db, now = Date.now()) {
  if (db.prepare('SELECT COUNT(*) n FROM plans').get().n) return;
  const ins = db.prepare("INSERT INTO plans (name, blurb, price_ngn, annual_price_ngn, custom, features, popular, sort, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,'system',?)");
  const J = JSON.stringify;
  ins.run('Starter', 'For small businesses getting started', 4900, 49900, 0, J(['Up to 1,000 contacts', 'WhatsApp and email campaigns', 'Basic analytics']), 0, 1, now);
  ins.run('Growth', 'For growing businesses', 14900, 149000, 0, J(['Up to 2,500 contacts', 'WhatsApp and email campaigns', 'Standard analytics']), 1, 2, now);
  ins.run('Pro', 'For busy marketing teams', 24900, 249000, 0, J(['Up to 5,000 contacts', 'WhatsApp and email campaigns', 'Advanced analytics']), 0, 3, now);
  ins.run('Business', 'For large operations', 39900, 399000, 0, J(['Up to 10,000 contacts', 'WhatsApp and email campaigns', 'Advanced analytics']), 0, 4, now);
  ins.run('Enterprise', 'For 20,000+ contacts and custom needs', 0, null, 1, J(['20,000+ contacts', 'Custom pricing', 'Talk to us about your needs']), 0, 5, now);
}
