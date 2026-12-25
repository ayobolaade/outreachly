import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const SQL = `
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS smtp_servers (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, name TEXT NOT NULL, provider TEXT NOT NULL DEFAULT 'custom',
  host TEXT NOT NULL, port INTEGER NOT NULL, encryption TEXT NOT NULL DEFAULT 'starttls', auth TEXT NOT NULL DEFAULT 'plain',
  username TEXT, secret_enc TEXT, sender_name TEXT NOT NULL DEFAULT '', sender_email TEXT NOT NULL,
  daily_limit INTEGER NOT NULL DEFAULT 500, hourly_limit INTEGER, min_gap INTEGER NOT NULL DEFAULT 0, max_gap INTEGER NOT NULL DEFAULT 0,
  weight INTEGER NOT NULL DEFAULT 1, priority INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'testing', last_error TEXT, last_tested_at INTEGER, tested_ok INTEGER NOT NULL DEFAULT 0,
  unavailable_until INTEGER, last_used_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS email_templates (
  id INTEGER PRIMARY KEY, user_id INTEGER, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'Newsletter',
  subject TEXT NOT NULL DEFAULT '', preview_text TEXT NOT NULL DEFAULT '', blocks TEXT, html TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '',
  is_shared INTEGER NOT NULL DEFAULT 0, created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS email_campaigns (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '', preview_text TEXT NOT NULL DEFAULT '', blocks TEXT, html TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '',
  from_name TEXT NOT NULL DEFAULT '', from_email TEXT NOT NULL DEFAULT '', reply_to TEXT NOT NULL DEFAULT '',
  audience TEXT NOT NULL DEFAULT '{"type":"all"}', strategy TEXT NOT NULL DEFAULT 'round_robin', smtp_ids TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'draft', scheduled_at INTEGER, tz TEXT NOT NULL DEFAULT 'Africa/Lagos', cfg TEXT NOT NULL DEFAULT '{}',
  track_opens INTEGER NOT NULL DEFAULT 1, track_clicks INTEGER NOT NULL DEFAULT 1, ab TEXT NOT NULL DEFAULT '{}', ab_state TEXT NOT NULL DEFAULT '{}',
  attachments TEXT NOT NULL DEFAULT '[]', pause_reason TEXT, next_send_at INTEGER, pause_until INTEGER, batch_count INTEGER NOT NULL DEFAULT 0,
  created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, started_at INTEGER, completed_at INTEGER);
CREATE TABLE IF NOT EXISTS email_recipients (
  id INTEGER PRIMARY KEY, campaign_id INTEGER NOT NULL, user_id INTEGER NOT NULL, contact_id INTEGER NOT NULL, email TEXT NOT NULL, token TEXT NOT NULL,
  variant TEXT, variation TEXT, subject_used TEXT, message_id TEXT, provider_id TEXT, smtp_id INTEGER, status TEXT NOT NULL DEFAULT 'queued', error TEXT,
  bounce_type TEXT, bounce_reason TEXT, attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER, sent_day TEXT,
  submitted_at INTEGER, delivered_at INTEGER, bounced_at INTEGER, created_at INTEGER NOT NULL, UNIQUE (campaign_id, contact_id));
CREATE INDEX IF NOT EXISTS er_campaign ON email_recipients(campaign_id, status);
CREATE INDEX IF NOT EXISTS er_token ON email_recipients(token);
CREATE INDEX IF NOT EXISTS er_msg ON email_recipients(message_id);
CREATE INDEX IF NOT EXISTS er_prov ON email_recipients(provider_id);
CREATE INDEX IF NOT EXISTS er_smtp ON email_recipients(smtp_id, submitted_at);
CREATE TABLE IF NOT EXISTS email_links (id INTEGER PRIMARY KEY, campaign_id INTEGER NOT NULL, url TEXT NOT NULL, UNIQUE (campaign_id, url));
CREATE TABLE IF NOT EXISTS email_events (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, campaign_id INTEGER, recipient_id INTEGER, type TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'tracking',
  data TEXT, ext_id TEXT UNIQUE, bot INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ee_campaign ON email_events(campaign_id, type);
CREATE INDEX IF NOT EXISTS ee_user ON email_events(user_id, type, at);
CREATE TABLE IF NOT EXISTS email_suppressions (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, email TEXT NOT NULL, reason TEXT NOT NULL, source TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, UNIQUE (user_id, email));
CREATE TABLE IF NOT EXISTS segments (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, name TEXT NOT NULL, filter TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS verify_jobs (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, source TEXT NOT NULL DEFAULT '', total INTEGER NOT NULL DEFAULT 0, counts TEXT NOT NULL DEFAULT '{}', results TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'done', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS domain_checks (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, domain TEXT NOT NULL, selector TEXT, spf TEXT, dkim TEXT, dmarc TEXT, checked_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS email_notifications (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, type TEXT NOT NULL, message TEXT NOT NULL, link TEXT, is_read INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS email_settings (user_id INTEGER PRIMARY KEY, json TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS email_files (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, path TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS audit_logs (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, actor TEXT, action TEXT NOT NULL, resource TEXT, resource_id TEXT, prev TEXT, next TEXT, at INTEGER NOT NULL);
`;

export function migrateEmail(db) {
  db.exec(SQL);
  const has = (t, c) => db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c);
  for (const [c, def] of [['company', 'TEXT'], ['tags', "TEXT NOT NULL DEFAULT ''"], ['custom', 'TEXT'], ['birthday', 'TEXT'], ['anniversary', 'TEXT'], ['email_status', 'TEXT'], ['email_verified_at', 'INTEGER'], ['source', 'TEXT']]) {
    if (!has('contacts', c)) db.exec(`ALTER TABLE contacts ADD COLUMN ${c} ${def}`);
  }
}

export function kvGet(db, k, dflt = null) {
  const r = db.prepare('SELECT v FROM kv WHERE k = ?').get(k);
  if (!r) return dflt;
  try { return JSON.parse(r.v); } catch { return dflt; }
}
export const kvSet = (db, k, v) => db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));

/** AES-256-GCM vault for SMTP credentials. The key comes from CREDENTIAL_KEY, else a random key kept in the database. */
export function makeVault(db, env = process.env) {
  let secret = env.CREDENTIAL_KEY || kvGet(db, 'credential_key');
  if (!secret) { secret = randomBytes(32).toString('hex'); kvSet(db, 'credential_key', secret); }
  const key = createHash('sha256').update(String(secret)).digest();
  return {
    seal(text) { const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', key, iv); const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]); return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.'); },
    open(blob) {
      if (!blob) return '';
      const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
      const d = createDecipheriv('aes-256-gcm', key, iv); d.setAuthTag(tag);
      return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
    },
  };
}

export const EMAIL_LIMIT_DEFAULTS = { max_smtp: 5, max_campaigns: 1000, max_attachment_mb: 5, max_total_attachment_mb: 10, max_image_mb: 2, max_verify_per_job: 5000, max_templates: 200, attachment_types: ['pdf', 'docx', 'xlsx', 'csv', 'jpg', 'jpeg', 'png'] };
export const emailLimits = (db) => ({ ...EMAIL_LIMIT_DEFAULTS, ...(kvGet(db, 'email_limits') ?? {}) });
