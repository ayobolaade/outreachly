import dns from 'node:dns/promises';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { renderBlocks } from '../../public/email-blocks.js';
import { smtpTest } from '../smtp.js';
import { normalizeEmail } from '../util.js';
import { emailLimits } from './schema.js';
import { sanitizeHtml, htmlToText, validateContent, renderVars, contactVars, expandSpintax } from './text.js';
import { resolveAudience, capacity, serverUsage, startCampaign, campaignStats, cfgOf, composeMessage, readAttachments, notify, releaseAb, usableServers, CFG_DEFAULTS } from './engine.js';

const J = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
export const PROVIDERS = {
  custom: { name: 'Custom SMTP server' },
  ses: { name: 'Amazon SES', port: 587, encryption: 'starttls' }, brevo: { name: 'Brevo', host: 'smtp-relay.brevo.com', port: 587, encryption: 'starttls' },
  mailgun: { name: 'Mailgun', host: 'smtp.mailgun.org', port: 587, encryption: 'starttls' }, sendgrid: { name: 'SendGrid', host: 'smtp.sendgrid.net', port: 587, encryption: 'starttls' },
  postmark: { name: 'Postmark', host: 'smtp.postmarkapp.com', port: 587, encryption: 'starttls' }, zoho: { name: 'Zoho Mail', host: 'smtp.zoho.com', port: 465, encryption: 'tls' },
  microsoft365: { name: 'Microsoft 365', host: 'smtp.office365.com', port: 587, encryption: 'starttls' }, gmail: { name: 'Gmail', host: 'smtp.gmail.com', port: 587, encryption: 'starttls' },
};
export const TEMPLATE_CATEGORIES = ['Welcome', 'Newsletter', 'Promotional', 'Product announcement', 'Event invitation', 'Transactional notification', 'Birthday', 'Anniversary', 'Follow-up', 'Re-engagement'];
const STRATEGIES = ['round_robin', 'weighted', 'priority', 'manual'];

export function registerEmailCore(ctx) {
  const { db, route, HttpError, bad, now, env, vault, send, baseUrl, tx } = ctx;
  const BASE = '/api/v1/email';
  const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d; };
  const own = (table, user, id, what) => { const r = db.prepare(`SELECT * FROM ${table} WHERE id = ? AND user_id = ?`).get(Number(id), user.id); if (!r) throw new HttpError(404, `${what} not found.`); return r; };
  const audit = (user, action, resource, id, prev = null, next = null) => db.prepare('INSERT INTO audit_logs (user_id, actor, action, resource, resource_id, prev, next, at) VALUES (?,?,?,?,?,?,?,?)').run(user.id, user.email, action, resource, String(id ?? ''), prev && JSON.stringify(prev).slice(0, 2000), next && JSON.stringify(next).slice(0, 2000), now());
  ctx.audit = audit;

  /* ---------- SMTP servers ---------- */
  async function assertPublicHost(host) {
    if (env.ALLOW_PRIVATE_SMTP === '1') return;
    let addrs;
    try { addrs = await dns.lookup(host, { all: true }); } catch { throw bad('That host name could not be found.'); }
    for (const { address } of addrs) {
      const priv = net.isIPv4(address)
        ? /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(address)
        : /^(::1|fe80|fc|fd|::ffff:(10|127|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))\.)/i.test(address) || address === '::';
      if (priv) throw bad('That host points to a private network address, which is not allowed.');
    }
  }
  const pubServer = (s) => ({
    id: s.id, name: s.name, provider: s.provider, host: s.host, port: s.port, encryption: s.encryption, auth: s.auth, username: s.username, has_secret: !!s.secret_enc,
    sender_name: s.sender_name, sender_email: s.sender_email, daily_limit: s.daily_limit, hourly_limit: s.hourly_limit, min_gap: s.min_gap, max_gap: s.max_gap, weight: s.weight, priority: s.priority,
    status: s.unavailable_until && s.unavailable_until > now() && s.status === 'active' ? 'unavailable' : s.status, last_error: s.last_error, last_tested_at: s.last_tested_at, tested_ok: !!s.tested_ok, last_used_at: s.last_used_at,
  });
  const readServer = async (body, existing = null) => {
    const provider = PROVIDERS[body.provider] ? body.provider : existing?.provider ?? 'custom';
    const host = String(body.host ?? existing?.host ?? PROVIDERS[provider].host ?? '').trim().toLowerCase();
    if (!/^[a-z0-9.-]+$/.test(host) || host.length > 253 || !host.includes('.') && host !== 'localhost') throw bad('Enter the SMTP host, for example smtp.yourprovider.com.');
    await assertPublicHost(host);
    const port = num(body.port ?? existing?.port ?? PROVIDERS[provider].port, 1, 65535, 587);
    const encryption = ['tls', 'starttls', 'none'].includes(body.encryption) ? body.encryption : existing?.encryption ?? (port === 465 ? 'tls' : 'starttls');
    const auth = ['plain', 'login', 'none'].includes(body.auth) ? body.auth : existing?.auth ?? 'plain';
    const sender_email = normalizeEmail(body.sender_email ?? existing?.sender_email);
    if (!sender_email) throw bad('Enter a valid sender email address.');
    const name = String(body.name ?? existing?.name ?? '').trim().slice(0, 80);
    if (!name) throw bad('Give the server a name.');
    const username = String(body.username ?? existing?.username ?? '').trim().slice(0, 200);
    const pass = body.password ? String(body.password).slice(0, 500) : null;
    if (auth !== 'none' && !username) throw bad('Enter the SMTP username.');
    if (auth !== 'none' && !pass && !existing?.secret_enc) throw bad('Enter the SMTP password or API key.');
    const daily = num(body.daily_limit ?? existing?.daily_limit, 1, 1000000, 500);
    const hourly = body.hourly_limit === '' || body.hourly_limit == null ? (body.hourly_limit === undefined ? existing?.hourly_limit ?? null : null) : num(body.hourly_limit, 1, 1000000, null);
    const min_gap = num(body.min_gap ?? existing?.min_gap, 0, 3600, 0), max_gap = num(body.max_gap ?? existing?.max_gap, min_gap, 3600, min_gap);
    return {
      provider, host, port, encryption, auth, sender_email, name, username: auth === 'none' ? '' : username, pass,
      sender_name: String(body.sender_name ?? existing?.sender_name ?? '').trim().slice(0, 80), daily_limit: daily, hourly_limit: hourly, min_gap, max_gap,
      weight: num(body.weight ?? existing?.weight, 1, 100, 1), priority: num(body.priority ?? existing?.priority, 1, 100, 1),
    };
  };
  const cfgFor = (s, pass) => ({ host: s.host, port: s.port, encryption: s.encryption, auth: s.auth, user: s.username, pass, from: s.sender_email, fromName: s.sender_name });
  const testServer = async (user, s, pass, testTo) => {
    const r = await smtpTest(cfgFor(s, pass), { testTo });
    return r;
  };

  route('GET', `${BASE}/providers`, true, () => ({ providers: Object.entries(PROVIDERS).map(([id, p]) => ({ id, ...p })) }));
  route('GET', `${BASE}/smtp-servers`, true, ({ user }) => ({
    servers: db.prepare('SELECT * FROM smtp_servers WHERE user_id = ? ORDER BY id').all(user.id).map((s) => ({ ...pubServer(s), usage: serverUsage(db, s, now()) })),
  }));
  route('POST', `${BASE}/smtp-servers/test`, true, async ({ user, body }) => {
    const v = await readServer(body);
    return testServer(user, { ...v, username: v.username }, v.pass, normalizeEmail(body.test_to) || undefined);
  });
  route('POST', `${BASE}/smtp-servers`, true, async ({ user, body }) => {
    if (db.prepare('SELECT COUNT(*) n FROM smtp_servers WHERE user_id = ?').get(user.id).n >= emailLimits(db).max_smtp) throw new HttpError(402, `You can connect up to ${emailLimits(db).max_smtp} SMTP servers.`);
    const v = await readServer(body);
    const t = now();
    const r = db.prepare(`INSERT INTO smtp_servers (user_id, name, provider, host, port, encryption, auth, username, secret_enc, sender_name, sender_email, daily_limit, hourly_limit, min_gap, max_gap, weight, priority, status, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'testing',?,?)`).run(user.id, v.name, v.provider, v.host, v.port, v.encryption, v.auth, v.username, v.pass ? vault.seal(v.pass) : null, v.sender_name, v.sender_email, v.daily_limit, v.hourly_limit, v.min_gap, v.max_gap, v.weight, v.priority, t, t);
    const id = Number(r.lastInsertRowid);
    audit(user, 'smtp.create', 'smtp_server', id, null, { name: v.name, host: v.host });
    return { id };
  });
  route('GET', `${BASE}/smtp-servers/(\\d+)`, true, ({ user, params }) => ({ server: pubServer(own('smtp_servers', user, params[0], 'Server')) }));
  route('PUT', `${BASE}/smtp-servers/(\\d+)`, true, async ({ user, params, body }) => {
    const s = own('smtp_servers', user, params[0], 'Server');
    const v = await readServer(body, s);
    const changed = v.host !== s.host || v.port !== s.port || v.username !== s.username || !!v.pass || v.encryption !== s.encryption || v.sender_email !== s.sender_email;
    db.prepare(`UPDATE smtp_servers SET name=?, provider=?, host=?, port=?, encryption=?, auth=?, username=?, secret_enc=COALESCE(?, secret_enc), sender_name=?, sender_email=?, daily_limit=?, hourly_limit=?, min_gap=?, max_gap=?, weight=?, priority=?,
      status=?, tested_ok=?, updated_at=? WHERE id=?`).run(v.name, v.provider, v.host, v.port, v.encryption, v.auth, v.username, v.pass ? vault.seal(v.pass) : null, v.sender_name, v.sender_email, v.daily_limit, v.hourly_limit, v.min_gap, v.max_gap, v.weight, v.priority,
      changed ? 'testing' : s.status, changed ? 0 : s.tested_ok, now(), s.id);
    audit(user, v.pass ? 'smtp.credentials_changed' : 'smtp.update', 'smtp_server', s.id, { name: s.name, host: s.host }, { name: v.name, host: v.host });
    return { ok: true, needs_test: changed };
  });
  route('DELETE', `${BASE}/smtp-servers/(\\d+)`, true, ({ user, params }) => {
    const s = own('smtp_servers', user, params[0], 'Server');
    const inUse = db.prepare("SELECT name, smtp_ids FROM email_campaigns WHERE user_id = ? AND status IN ('sending','scheduled','paused')").all(user.id).find((c) => J(c.smtp_ids, []).includes(s.id));
    if (inUse) throw new HttpError(409, `"${inUse.name}" is using this server. Pause or cancel it first.`);
    db.prepare('DELETE FROM smtp_servers WHERE id = ?').run(s.id);
    audit(user, 'smtp.delete', 'smtp_server', s.id, { name: s.name });
    return { ok: true };
  });
  route('POST', `${BASE}/smtp-servers/(\\d+)/test`, true, async ({ user, params, body }) => {
    const s = own('smtp_servers', user, params[0], 'Server');
    await assertPublicHost(s.host);
    const r = await testServer(user, s, vault.open(s.secret_enc), normalizeEmail(body.test_to) || undefined);
    const status = r.ok ? (s.status === 'paused' || s.status === 'disabled' ? s.status : 'active') : { auth_error: 'auth_error', sending_restricted: 'restricted', provider_unavailable: 'unavailable', timeout: 'unavailable', connection_failed: 'unavailable' }[r.status] ?? 'testing';
    db.prepare('UPDATE smtp_servers SET status=?, tested_ok=?, last_error=?, last_tested_at=?, unavailable_until=NULL WHERE id=?').run(status, r.ok ? 1 : 0, r.ok ? null : r.error ?? r.status, now(), s.id);
    return r;
  });
  route('POST', `${BASE}/smtp-servers/(\\d+)/pause`, true, ({ user, params }) => { const s = own('smtp_servers', user, params[0], 'Server'); db.prepare("UPDATE smtp_servers SET status='paused' WHERE id=?").run(s.id); audit(user, 'smtp.pause', 'smtp_server', s.id); return { ok: true }; });
  route('POST', `${BASE}/smtp-servers/(\\d+)/activate`, true, ({ user, params }) => {
    const s = own('smtp_servers', user, params[0], 'Server');
    if (!s.tested_ok) throw bad('Test the connection first. Only servers that pass the test can be activated.');
    db.prepare("UPDATE smtp_servers SET status='active', unavailable_until=NULL WHERE id=?").run(s.id); audit(user, 'smtp.activate', 'smtp_server', s.id); return { ok: true };
  });
  route('GET', `${BASE}/smtp-servers/(\\d+)/usage`, true, ({ user, params }) => {
    const s = own('smtp_servers', user, params[0], 'Server');
    const days = db.prepare("SELECT sent_day d, COUNT(*) n, SUM(status='bounced') b FROM email_recipients WHERE smtp_id = ? AND sent_day IS NOT NULL GROUP BY sent_day ORDER BY d DESC LIMIT 14").all(s.id);
    return { usage: serverUsage(db, s, now()), days };
  });

  /* ---------- templates ---------- */
  const readTemplate = (body) => {
    const name = String(body.name ?? '').trim().slice(0, 120);
    if (!name) throw bad('Give the template a name.');
    const category = TEMPLATE_CATEGORIES.includes(body.category) ? body.category : 'Newsletter';
    const theme = { bg: body.theme?.bg, font: body.theme?.font, preview: body.preview_text };
    const blocks = Array.isArray(body.blocks) ? body.blocks.slice(0, 60) : null;
    const html = blocks ? sanitizeHtml(renderBlocks(blocks, theme)) : sanitizeHtml(String(body.html ?? '').slice(0, 400000));
    const text = String(body.text ?? '').slice(0, 100000) || htmlToText(html);
    return { name, category, description: String(body.description ?? '').slice(0, 300), subject: String(body.subject ?? '').slice(0, 200), preview_text: String(body.preview_text ?? '').slice(0, 200), blocks: blocks ? JSON.stringify({ blocks, theme: body.theme ?? {} }) : null, html, text };
  };
  const pubTemplate = (t, full = false) => ({ id: t.id, name: t.name, description: t.description, category: t.category, subject: t.subject, preview_text: t.preview_text, is_shared: !!t.is_shared, created_by: t.created_by, updated_at: t.updated_at, ...(full ? { html: t.html, text: t.text, ...(t.blocks ? J(t.blocks, {}) : {}) } : {}) });
  route('GET', `${BASE}/templates`, true, ({ user, query }) => {
    const cat = query.get('category');
    return { categories: TEMPLATE_CATEGORIES, templates: db.prepare(`SELECT * FROM email_templates WHERE (user_id = ? OR is_shared = 1) ${cat ? 'AND category = ?' : ''} ORDER BY is_shared DESC, updated_at DESC LIMIT 300`).all(...(cat ? [user.id, cat] : [user.id])).map((t) => ({ ...pubTemplate(t), ...(query.get('thumbs') ? { html: t.html } : {}) })) };
  });
  route('POST', `${BASE}/templates`, true, ({ user, body }) => {
    if (db.prepare('SELECT COUNT(*) n FROM email_templates WHERE user_id = ?').get(user.id).n >= emailLimits(db).max_templates) throw new HttpError(402, 'You have reached your template limit.');
    const t = readTemplate(body), n = now();
    const r = db.prepare('INSERT INTO email_templates (user_id, name, description, category, subject, preview_text, blocks, html, text, is_shared, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?)').run(user.id, t.name, t.description, t.category, t.subject, t.preview_text, t.blocks, t.html, t.text, user.email, n, n);
    audit(user, 'template.create', 'template', r.lastInsertRowid, null, { name: t.name });
    return { id: Number(r.lastInsertRowid) };
  });
  route('GET', `${BASE}/templates/(\\d+)`, true, ({ user, params }) => {
    const t = db.prepare('SELECT * FROM email_templates WHERE id = ? AND (user_id = ? OR is_shared = 1)').get(Number(params[0]), user.id);
    if (!t) throw new HttpError(404, 'Template not found.');
    return { template: pubTemplate(t, true) };
  });
  route('PUT', `${BASE}/templates/(\\d+)`, true, ({ user, params, body }) => {
    const e = own('email_templates', user, params[0], 'Template');
    const t = readTemplate(body);
    db.prepare('UPDATE email_templates SET name=?, description=?, category=?, subject=?, preview_text=?, blocks=?, html=?, text=?, updated_at=? WHERE id=?').run(t.name, t.description, t.category, t.subject, t.preview_text, t.blocks, t.html, t.text, now(), e.id);
    audit(user, 'template.update', 'template', e.id);
    return { ok: true };
  });
  route('DELETE', `${BASE}/templates/(\\d+)`, true, ({ user, params }) => { const e = own('email_templates', user, params[0], 'Template'); db.prepare('DELETE FROM email_templates WHERE id = ?').run(e.id); audit(user, 'template.delete', 'template', e.id); return { ok: true }; });
  route('POST', `${BASE}/templates/(\\d+)/duplicate`, true, ({ user, params }) => {
    const t = db.prepare('SELECT * FROM email_templates WHERE id = ? AND (user_id = ? OR is_shared = 1)').get(Number(params[0]), user.id);
    if (!t) throw new HttpError(404, 'Template not found.');
    const n = now();
    const r = db.prepare('INSERT INTO email_templates (user_id, name, description, category, subject, preview_text, blocks, html, text, is_shared, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?)').run(user.id, `${t.name} (copy)`.slice(0, 120), t.description, t.category, t.subject, t.preview_text, t.blocks, t.html, t.text, user.email, n, n);
    return { id: Number(r.lastInsertRowid) };
  });
  route('GET', `${BASE}/templates/(\\d+)/export`, true, ({ user, params }) => {
    const t = db.prepare('SELECT * FROM email_templates WHERE id = ? AND (user_id = ? OR is_shared = 1)').get(Number(params[0]), user.id);
    if (!t) throw new HttpError(404, 'Template not found.');
    return { download: { name: `${t.name.replace(/[^\w-]+/g, '_')}.html`, type: 'text/html; charset=utf-8', data: t.html } };
  });

  /* ---------- campaigns ---------- */
  const limitsTotalAttach = (user, ids) => {
    if (!ids.length) return;
    const rows = db.prepare(`SELECT size FROM email_files WHERE user_id = ? AND kind = 'attachment' AND id IN (${ids.map(() => '?').join(',')})`).all(user.id, ...ids);
    if (rows.length !== ids.length) throw bad('One of the attachments was not found.');
    const L = emailLimits(db);
    if (rows.reduce((n, r) => n + r.size, 0) > L.max_total_attachment_mb * 1048576) throw bad(`Attachments together must be under ${L.max_total_attachment_mb} MB. For larger files, add a download link instead.`);
  };
  const readCampaign = (user, body, e = {}) => {
    const g = (k, d = '') => (body[k] !== undefined ? body[k] : e[k] ?? d);
    const name = String(g('name')).trim().slice(0, 120);
    if (!name) throw bad('Give the campaign a name.');
    const blocksIn = body.blocks !== undefined ? body.blocks : e.blocks ? J(e.blocks, {}).blocks : null;
    const theme = body.theme ?? (e.blocks ? J(e.blocks, {}).theme : {}) ?? {};
    const preview = String(g('preview_text')).slice(0, 200);
    let html = body.html !== undefined || Array.isArray(body.blocks) ? null : e.html ?? '';
    if (html === null) html = Array.isArray(blocksIn) ? renderBlocks(blocksIn.slice(0, 60), { ...theme, preview }) : String(body.html ?? '').slice(0, 400000);
    html = sanitizeHtml(html);
    const text = body.text !== undefined ? String(body.text).slice(0, 100000) : e.text ?? '';
    const strategy = STRATEGIES.includes(g('strategy', 'round_robin')) ? g('strategy', 'round_robin') : 'round_robin';
    const smtp_ids = [...new Set((Array.isArray(body.smtp_ids) ? body.smtp_ids : J(e.smtp_ids, [])).map(Number).filter(Boolean))].slice(0, 20);
    const wantsManaged = (Array.isArray(body.smtp_ids) ? body.smtp_ids : J(e.smtp_ids, [])).map(Number).includes(0);
    if (wantsManaged && !managed().enabled) throw bad('Outreachly sending is not available right now. Connect your own SMTP server.');
    const own_ids = smtp_ids.filter(Boolean);
    if (own_ids.length) {
      const ok = db.prepare(`SELECT id FROM smtp_servers WHERE user_id = ? AND id IN (${own_ids.map(() => '?').join(',')})`).all(user.id, ...own_ids).length;
      if (ok !== own_ids.length) throw bad('Choose your own SMTP servers.');
    }
    if (wantsManaged) smtp_ids.unshift(0);
    const att = (Array.isArray(body.attachments) ? body.attachments : J(e.attachments, [])).map(Number).filter(Boolean).slice(0, 10);
    limitsTotalAttach(user, att);
    const cfgIn = { ...cfgOf(e), ...(body.cfg ?? {}) };
    const w = cfgIn.window && typeof cfgIn.window === 'object' ? { start: num(cfgIn.window.start, 0, 23, 8), end: num(cfgIn.window.end, 1, 24, 18), days: (cfgIn.window.days ?? [0, 1, 2, 3, 4, 5, 6]).map(Number).filter((d) => d >= 0 && d <= 6) } : null;
    const min_gap = num(cfgIn.min_gap, 0, 3600, CFG_DEFAULTS.min_gap);
    const cfg = { min_gap, max_gap: num(cfgIn.max_gap, min_gap, 3600, Math.max(min_gap, CFG_DEFAULTS.max_gap)), per_hour: num(cfgIn.per_hour, 0, 1000000, 0), per_day: num(cfgIn.per_day, 0, 1000000, 0), pause_after: num(cfgIn.pause_after, 0, 100000, 0), pause_minutes: num(cfgIn.pause_minutes, 1, 1440, 10), auto_resume: cfgIn.auto_resume !== false, window: w };
    const abIn = body.ab ?? J(e.ab, {});
    const ab = abIn?.enabled ? { enabled: true, subject_a: String(abIn.subject_a ?? '').slice(0, 200), subject_b: String(abIn.subject_b ?? '').slice(0, 200), test_pct: num(abIn.test_pct, 2, 50, 20), metric: abIn.metric === 'clicks' ? 'clicks' : 'opens', duration_minutes: num(abIn.duration_minutes, 1, 10080, 60), min_sample: num(abIn.min_sample, 5, 10000, 30), auto: abIn.auto !== false } : {};
    if (ab.enabled && (!ab.subject_a || !ab.subject_b)) throw bad('Enter both subject lines for the A/B test.');
    let tz = 'Africa/Lagos';
    try { new Intl.DateTimeFormat('en', { timeZone: g('tz', 'Africa/Lagos') }); tz = g('tz', 'Africa/Lagos'); } catch { /* default */ }
    const audience = body.audience ? JSON.stringify(body.audience).slice(0, 20000) : e.audience ?? '{"type":"all"}';
    const fromEmail = g('from_email') ? normalizeEmail(g('from_email')) : '';
    if (g('from_email') && !fromEmail) throw bad('Enter a valid sender email.');
    const replyTo = g('reply_to') ? normalizeEmail(g('reply_to')) : '';
    if (g('reply_to') && !replyTo) throw bad('Enter a valid reply-to email.');
    return {
      name, description: String(g('description')).slice(0, 500), category: String(g('category')).slice(0, 60), tags: String(Array.isArray(body.tags) ? body.tags.join(',') : g('tags')).slice(0, 200),
      subject: String(g('subject')).slice(0, 200), preview_text: preview, blocks: Array.isArray(blocksIn) ? JSON.stringify({ blocks: blocksIn.slice(0, 60), theme }) : null, html, text,
      from_name: String(g('from_name')).slice(0, 80), from_email: fromEmail ?? '', reply_to: replyTo ?? '', audience, strategy, smtp_ids: JSON.stringify(smtp_ids), tz, cfg: JSON.stringify(cfg),
      track_opens: body.track_opens !== undefined ? (body.track_opens ? 1 : 0) : e.track_opens ?? 1, track_clicks: body.track_clicks !== undefined ? (body.track_clicks ? 1 : 0) : e.track_clicks ?? 1, ab: JSON.stringify(ab), attachments: JSON.stringify(att),
    };
  };
  const pubCampaign = (c) => ({
    id: c.id, name: c.name, description: c.description, category: c.category, tags: c.tags, subject: c.subject, preview_text: c.preview_text, from_name: c.from_name, from_email: c.from_email, reply_to: c.reply_to,
    audience: J(c.audience, {}), strategy: c.strategy, smtp_ids: J(c.smtp_ids, []), status: c.status, scheduled_at: c.scheduled_at, tz: c.tz, cfg: cfgOf(c), track_opens: !!c.track_opens, track_clicks: !!c.track_clicks,
    ab: J(c.ab, {}), ab_state: J(c.ab_state, {}), attachments: J(c.attachments, []), pause_reason: c.pause_reason, created_at: c.created_at, started_at: c.started_at, completed_at: c.completed_at,
    ...(c.blocks ? J(c.blocks, {}) : {}),
  });
  const sampleContact = (user, id) => db.prepare('SELECT * FROM contacts WHERE user_id = ? AND email IS NOT NULL ' + (id ? 'AND id = ?' : '') + ' ORDER BY id LIMIT 1').get(...(id ? [user.id, Number(id)] : [user.id]))
    ?? { name: 'Adaeze Okafor', email: 'sample@example.com', company: 'Sample Ltd', phone: '2348031234567', unsub_token: 'a'.repeat(32) };
  const audit_ = audit;

  route('GET', `${BASE}/campaigns`, true, ({ user, query }) => {
    const st = query.get('status');
    const rows = db.prepare(`SELECT * FROM email_campaigns WHERE user_id = ? ${st ? 'AND status = ?' : ''} ORDER BY id DESC LIMIT 300`).all(...(st ? [user.id, st] : [user.id]));
    return { campaigns: rows.map((c) => { const s = campaignStats(db, c.id); const aud = J(c.audience, {}); const srv = J(c.smtp_ids, []); return { ...pubCampaign(c), audience_label: aud.type ?? 'all', smtp_count: srv.length, recipients: s.total, delivered: s.delivered, accepted: s.accepted, bounced: s.bounced, rates: s.rates }; }) };
  });
  route('POST', `${BASE}/campaigns`, true, ({ user, body }) => {
    if (db.prepare('SELECT COUNT(*) n FROM email_campaigns WHERE user_id = ?').get(user.id).n >= emailLimits(db).max_campaigns) throw new HttpError(402, 'You have reached your campaign limit.');
    const st = ctx.emailSettings(user.id);
    const v = readCampaign(user, { from_name: st.sender_name, from_email: st.sender_email, reply_to: st.reply_to, tz: st.tz, cfg: st.cfg, track_opens: st.track_opens, track_clicks: st.track_clicks, smtp_ids: st.default_smtp_id ? [st.default_smtp_id] : [], ...body });
    const n = now();
    const r = db.prepare(`INSERT INTO email_campaigns (user_id, name, description, category, tags, subject, preview_text, blocks, html, text, from_name, from_email, reply_to, audience, strategy, smtp_ids, tz, cfg, track_opens, track_clicks, ab, attachments, created_by, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(user.id, v.name, v.description, v.category, v.tags, v.subject, v.preview_text, v.blocks, v.html, v.text, v.from_name, v.from_email, v.reply_to, v.audience, v.strategy, v.smtp_ids, v.tz, v.cfg, v.track_opens, v.track_clicks, v.ab, v.attachments, user.email, n, n);
    audit_(user, 'campaign.create', 'campaign', r.lastInsertRowid, null, { name: v.name });
    return { id: Number(r.lastInsertRowid) };
  });
  route('GET', `${BASE}/campaigns/(\\d+)`, true, ({ user, params }) => {
    const c = own('email_campaigns', user, params[0], 'Campaign');
    return { campaign: { ...pubCampaign(c), html: c.html, text: c.text }, stats: campaignStats(db, c.id) };
  });
  route('PUT', `${BASE}/campaigns/(\\d+)`, true, ({ user, params, body }) => {
    const c = own('email_campaigns', user, params[0], 'Campaign');
    if (c.status !== 'draft') throw new HttpError(409, 'Only drafts can be edited. Duplicate the campaign to change a sent one.');
    const v = readCampaign(user, body, c);
    db.prepare(`UPDATE email_campaigns SET name=?, description=?, category=?, tags=?, subject=?, preview_text=?, blocks=?, html=?, text=?, from_name=?, from_email=?, reply_to=?, audience=?, strategy=?, smtp_ids=?, tz=?, cfg=?, track_opens=?, track_clicks=?, ab=?, attachments=?, updated_at=? WHERE id=?`)
      .run(v.name, v.description, v.category, v.tags, v.subject, v.preview_text, v.blocks, v.html, v.text, v.from_name, v.from_email, v.reply_to, v.audience, v.strategy, v.smtp_ids, v.tz, v.cfg, v.track_opens, v.track_clicks, v.ab, v.attachments, now(), c.id);
    return { ok: true };
  });
  route('DELETE', `${BASE}/campaigns/(\\d+)`, true, ({ user, params }) => {
    const c = own('email_campaigns', user, params[0], 'Campaign');
    if (c.status !== 'draft' && c.status !== 'cancelled') throw new HttpError(409, 'Only drafts can be deleted. Cancel a running campaign first.');
    tx(db, () => { db.prepare('DELETE FROM email_recipients WHERE campaign_id = ?').run(c.id); db.prepare('DELETE FROM email_campaigns WHERE id = ?').run(c.id); });
    audit_(user, 'campaign.delete', 'campaign', c.id, { name: c.name });
    return { ok: true };
  });
  route('POST', `${BASE}/campaigns/(\\d+)/duplicate`, true, ({ user, params }) => {
    const c = own('email_campaigns', user, params[0], 'Campaign');
    const n = now();
    const r = db.prepare(`INSERT INTO email_campaigns (user_id, name, description, category, tags, subject, preview_text, blocks, html, text, from_name, from_email, reply_to, audience, strategy, smtp_ids, tz, cfg, track_opens, track_clicks, ab, attachments, created_by, created_at, updated_at)
      SELECT user_id, substr(name || ' (copy)', 1, 120), description, category, tags, subject, preview_text, blocks, html, text, from_name, from_email, reply_to, audience, strategy, smtp_ids, tz, cfg, track_opens, track_clicks, ab, attachments, ?, ?, ? FROM email_campaigns WHERE id = ?`).run(user.email, n, n, c.id);
    return { id: Number(r.lastInsertRowid) };
  });

  const render = (user, c, contactId, { tracking = false } = {}) => {
    const contact = sampleContact(user, contactId);
    const r = { id: 1, token: 'preview', variant: null };
    const m = composeMessage(db, { ...c, track_clicks: tracking ? c.track_clicks : 0, track_opens: tracking ? c.track_opens : 0 }, r, { ...contact, unsub_token: contact.unsub_token ?? 'a'.repeat(32) }, { baseUrl, tracking });
    return { ...m, contact: { name: contact.name, email: contact.email } };
  };
  route('POST', `${BASE}/campaigns/(\\d+)/preview`, true, ({ user, params, body }) => {
    const c = own('email_campaigns', user, params[0], 'Campaign');
    const m = render(user, c, body.contact_id);
    return { subject: m.subject, html: m.html ?? null, text: m.text, contact: m.contact, variation: m.variation };
  });
  route('POST', '/api/v1/email/preview', true, ({ user, body }) => {
    // Preview unsaved content from the editor.
    const theme = body.theme ?? {};
    const html = sanitizeHtml(Array.isArray(body.blocks) ? renderBlocks(body.blocks.slice(0, 60), { ...theme, preview: body.preview_text }) : String(body.html ?? '').slice(0, 400000));
    const c = { id: 0, user_id: user.id, subject: String(body.subject ?? ''), html, text: String(body.text ?? ''), ab: '{}', track_clicks: 0, track_opens: 0 };
    const m = render(user, c, body.contact_id);
    return { subject: m.subject, html: m.html ?? null, text: m.text, contact: m.contact, validation: validateContent({ subject: c.subject, html, text: c.text }) };
  });
  route('POST', `${BASE}/campaigns/(\\d+)/test-send`, true, async ({ user, params, body }) => {
    const c = own('email_campaigns', user, params[0], 'Campaign');
    const to = (Array.isArray(body.to) ? body.to : [body.to]).map(normalizeEmail).filter(Boolean).slice(0, 5);
    if (!to.length) throw bad('Enter an email address to send the test to.');
    const hour = db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE user_id = ? AND action = 'campaign.test_send' AND at > ?").get(user.id, now() - 3600000).n;
    if (hour >= 20) throw new HttpError(429, 'You have sent many test emails this hour. Try again later.');
    const servers = usableServers(db, J(c.smtp_ids, []), now());
    if (!servers.length) throw bad('Choose at least one SMTP server that has passed its connection test.');
    const server = servers[0];
    const results = [];
    for (const addr of to) {
      const m = render(user, c, body.contact_id);
      const r = await send(server, vault.open(server.secret_enc), { to: addr, subject: `[Test] ${m.subject}`, text: m.text, html: m.html, fromName: c.from_name || server.sender_name, from: c.from_email || server.sender_email, replyTo: c.reply_to || undefined, attachments: readAttachments(db, c) });
      results.push({ to: addr, ok: r.ok, error: r.error ?? null });
    }
    audit_(user, 'campaign.test_send', 'campaign', c.id, null, { count: to.length });
    return { results };
  });

  const checkCampaign = async (user, c) => {
    const content = validateContent({ subject: c.ab && J(c.ab, {}).enabled ? J(c.ab, {}).subject_a || c.subject : c.subject, html: c.html, text: c.text });
    const errors = [...content.errors], warnings = [...content.warnings];
    if (J(c.ab, {}).enabled) { const ab = J(c.ab, {}); for (const s of [ab.subject_a, ab.subject_b]) { const e = validateContent({ subject: s, html: 'x' }).errors.filter((x) => x.startsWith('Variations')); errors.push(...e); } }
    const ids = J(c.smtp_ids, []);
    const servers = ids.filter(Boolean).length ? db.prepare(`SELECT * FROM smtp_servers WHERE id IN (${ids.filter(Boolean).map(() => '?').join(',')})`).all(...ids.filter(Boolean)) : [];
    const usable = usableServers(db, ids, now());
    if (!ids.length) errors.push('Choose an SMTP server.');
    else if (!usable.length) errors.push('None of the selected SMTP servers is active and tested.');
    else if (usable.length < ids.length) warnings.push(`${ids.length - usable.length} selected server(s) are not active and will be skipped.`);
    const hasManaged = ids.includes(0);
    const from = hasManaged && !servers.length ? (usable[0]?.sender_email ?? '') : c.from_email || usable[0]?.sender_email || servers[0]?.sender_email || '';
    if (hasManaged && !c.reply_to && !user.email) errors.push('Add a reply-to address so replies reach you.');
    if (!from) errors.push('Set a sender email address.');
    else if (!hasManaged && servers.length && !servers.some((s) => s.sender_email.toLowerCase() === from.toLowerCase() || s.sender_email.split('@')[1].toLowerCase() === from.split('@')[1].toLowerCase())) errors.push('The sender email must match a connected server sender, or share its domain. Your provider will reject other senders.');
    const aud = resolveAudience(db, user.id, J(c.audience, { type: 'all' }));
    if (!aud.eligible.length) errors.push('No eligible recipients in this audience.');
    const cfg = cfgOf(c);
    const cap = capacity(db, ids, now(), c.tz);
    const avgGap = (cfg.min_gap + cfg.max_gap) / 2;
    const n = aud.eligible.length;
    const pauses = cfg.pause_after ? Math.floor(n / cfg.pause_after) * cfg.pause_minutes * 60 : 0;
    const seconds = n * avgGap + pauses;
    const sender = hasManaged && !servers.length ? null : from.split('@')[1]?.toLowerCase();
    const dc = sender ? db.prepare('SELECT * FROM domain_checks WHERE user_id = ? AND domain = ?').get(user.id, sender) : null;
    const authn = dc ? { spf: J(dc.spf, null)?.status ?? 'unchecked', dkim: J(dc.dkim, null)?.status ?? 'unchecked', dmarc: J(dc.dmarc, null)?.status ?? 'unchecked' } : { spf: 'unchecked', dkim: 'unchecked', dmarc: 'unchecked' };
    if (sender && Object.values(authn).some((x) => x !== 'pass')) warnings.push(`${sender} has sender authentication that is missing or unchecked (SPF ${authn.spf}, DKIM ${authn.dkim}, DMARC ${authn.dmarc}). Check it under Deliverability.`);
    if (n > cap && cap >= 0 && usable.length) warnings.push(`Your servers can send ${cap.toLocaleString('en-NG')} more today. The rest will go out automatically over the next days.`);
    if (aud.excluded.suppressed + aud.excluded.unsubscribed) warnings.push(`${aud.excluded.suppressed + aud.excluded.unsubscribed} people are excluded because they unsubscribed or are suppressed.`);
    return { errors, warnings, recipients: n, selected: aud.total, excluded: aud.excluded, capacity_today: cap, estimated_seconds: Math.round(seconds), will_span_days: n > cap && usable.length > 0, authentication: authn, from };
  };
  route('POST', `${BASE}/campaigns/(\\d+)/validate`, true, async ({ user, params }) => checkCampaign(user, own('email_campaigns', user, params[0], 'Campaign')));
  const gate = (user) => {
    if (env.REQUIRE_KEYS === '1' && !ctx.isAdminEmail(user.email) && !((user.email_until ?? 0) > now())) throw new HttpError(402, 'You need Email access to send. Redeem an access key in Settings.');
  };
  const launch = async (user, c, scheduledAt) => {
    gate(user);
    if (c.status !== 'draft') throw new HttpError(409, 'This campaign has already been sent or scheduled.');
    const v = await checkCampaign(user, c);
    if (v.errors.length) throw bad(v.errors[0]);
    const q = ctx.quota(user).email_monthly;
    const monthStart = Date.parse(new Date(now()).toISOString().slice(0, 8) + '01T00:00:00Z');
    const usedMonth = db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE user_id = ? AND submitted_at >= ? AND status IN ('sent','delivered','bounced')").get(user.id, monthStart).n;
    const queuedNow = db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE user_id = ? AND status IN ('queued','held','sending')").get(user.id).n;
    if (usedMonth + queuedNow + v.recipients > q) throw new HttpError(402, `This would go over your plan's ${q.toLocaleString('en-NG')} emails a month. You have used ${usedMonth.toLocaleString('en-NG')}. Upgrade your plan or send to fewer people.`);
    if (!c.from_email) db.prepare('UPDATE email_campaigns SET from_email = ? WHERE id = ?').run(v.from, c.id);
    if (scheduledAt) {
      if (scheduledAt < now() + 30000) throw bad('Choose a time at least a minute from now.');
      db.prepare("UPDATE email_campaigns SET status='scheduled', scheduled_at=? WHERE id=?").run(scheduledAt, c.id);
      audit_(user, 'campaign.schedule', 'campaign', c.id, null, { at: scheduledAt });
      return { scheduled_at: scheduledAt, recipients: v.recipients };
    }
    const r = startCampaign(db, db.prepare('SELECT * FROM email_campaigns WHERE id = ?').get(c.id), now());
    if (!r.ok) throw bad(r.error);
    audit_(user, 'campaign.send', 'campaign', c.id, null, { recipients: r.queued });
    return { queued: r.queued, excluded: r.excluded };
  };
  route('POST', `${BASE}/campaigns/(\\d+)/send`, true, ({ user, params }) => launch(user, own('email_campaigns', user, params[0], 'Campaign'), null));
  route('POST', `${BASE}/campaigns/(\\d+)/schedule`, true, ({ user, params, body }) => launch(user, own('email_campaigns', user, params[0], 'Campaign'), Number(body.at) || 0));
  route('POST', `${BASE}/campaigns/(\\d+)/pause`, true, ({ user, params }) => {
    const c = own('email_campaigns', user, params[0], 'Campaign');
    if (c.status !== 'sending') throw new HttpError(409, 'Only a sending campaign can be paused.');
    db.prepare("UPDATE email_campaigns SET status='paused', pause_reason='Paused by you.' WHERE id=?").run(c.id); audit_(user, 'campaign.pause', 'campaign', c.id); return { ok: true };
  });
  route('POST', `${BASE}/campaigns/(\\d+)/resume`, true, ({ user, params }) => {
    const c = own('email_campaigns', user, params[0], 'Campaign');
    if (c.status !== 'paused') throw new HttpError(409, 'Only a paused campaign can be resumed.');
    if (J(c.ab_state, {}).phase === 'awaiting') throw bad('Choose the winning version first.');
    db.prepare("UPDATE email_campaigns SET status='sending', pause_reason=NULL, pause_until=NULL, next_send_at=NULL WHERE id=?").run(c.id); audit_(user, 'campaign.resume', 'campaign', c.id); return { ok: true };
  });
  route('POST', `${BASE}/campaigns/(\\d+)/cancel`, true, ({ user, params }) => {
    const c = own('email_campaigns', user, params[0], 'Campaign');
    if (!['sending', 'paused', 'scheduled'].includes(c.status)) throw new HttpError(409, 'This campaign is not running.');
    tx(db, () => { db.prepare("UPDATE email_recipients SET status='skipped', error='Campaign cancelled' WHERE campaign_id = ? AND status IN ('queued','held')").run(c.id); db.prepare("UPDATE email_campaigns SET status='cancelled', pause_reason=NULL WHERE id=?").run(c.id); });
    audit_(user, 'campaign.cancel', 'campaign', c.id); return { ok: true };
  });
  route('POST', `${BASE}/campaigns/(\\d+)/ab-winner`, true, ({ user, params, body }) => {
    const c = own('email_campaigns', user, params[0], 'Campaign');
    if (!['A', 'B'].includes(body.winner)) throw bad('Choose version A or B.');
    if (J(c.ab_state, {}).phase !== 'awaiting') throw new HttpError(409, 'This test is not waiting for a decision.');
    releaseAb(db, c, body.winner, now()); audit_(user, 'campaign.ab_winner', 'campaign', c.id, null, { winner: body.winner }); return { ok: true };
  });
  route('GET', `${BASE}/campaigns/(\\d+)/recipients`, true, ({ user, params, query }) => {
    const c = own('email_campaigns', user, params[0], 'Campaign');
    const st = query.get('status');
    const rows = db.prepare(`SELECT r.id, r.email, r.status, r.variant, r.error, r.bounce_type, r.bounce_reason, r.submitted_at, r.delivered_at, r.smtp_id, ct.name FROM email_recipients r LEFT JOIN contacts ct ON ct.id = r.contact_id WHERE r.campaign_id = ? ${st ? 'AND r.status = ?' : ''} ORDER BY r.id LIMIT 500`).all(...(st ? [c.id, st] : [c.id]));
    return { recipients: rows };
  });
  route('GET', `${BASE}/campaigns/(\\d+)/report`, true, ({ user, params }) => {
    const c = own('email_campaigns', user, params[0], 'Campaign');
    const stats = campaignStats(db, c.id);
    const links = db.prepare("SELECT l.url, COUNT(e.id) clicks, COUNT(DISTINCT e.recipient_id) unique_clicks FROM email_links l LEFT JOIN email_events e ON e.type='click' AND e.bot=0 AND json_extract(e.data,'$.link') = l.id WHERE l.campaign_id = ? GROUP BY l.id ORDER BY clicks DESC").all(c.id);
    const smtp = db.prepare("SELECT s.id, s.name, COUNT(*) sent, SUM(r.status='bounced') bounced FROM email_recipients r JOIN smtp_servers s ON s.id = r.smtp_id WHERE r.campaign_id = ? GROUP BY s.id").all(c.id);
    const bounces = db.prepare("SELECT COALESCE(bounce_reason,'Unknown') reason, bounce_type type, COUNT(*) n FROM email_recipients WHERE campaign_id = ? AND status IN ('bounced') GROUP BY reason, type ORDER BY n DESC").all(c.id);
    const trend = db.prepare("SELECT strftime('%Y-%m-%d %H:00', at/1000, 'unixepoch') h, type, COUNT(*) n FROM email_events WHERE campaign_id = ? AND bot = 0 AND type IN ('open','click') GROUP BY h, type ORDER BY h LIMIT 200").all(c.id);
    const engaged = db.prepare("SELECT r.email, SUM(e.type='open') opens, SUM(e.type='click') clicks FROM email_events e JOIN email_recipients r ON r.id = e.recipient_id WHERE e.campaign_id = ? AND e.bot = 0 AND e.type IN ('open','click') GROUP BY r.id ORDER BY clicks DESC, opens DESC LIMIT 20").all(c.id);
    const activity = db.prepare("SELECT e.type, e.at, r.email FROM email_events e LEFT JOIN email_recipients r ON r.id = e.recipient_id WHERE e.campaign_id = ? ORDER BY e.id DESC LIMIT 30").all(c.id);
    const unsubs = db.prepare("SELECT COUNT(*) n FROM email_events WHERE campaign_id = ? AND type = 'unsubscribe'").get(c.id).n;
    return { campaign: pubCampaign(c), stats, links, smtp, bounces, trend, engaged, activity, unsubscribes: unsubs, ab: { config: J(c.ab, {}), state: J(c.ab_state, {}), counts: J(c.ab_state, {}).counts ?? null } };
  });

  /* ---------- segments, suppressions, settings, notifications, audit ---------- */
  route('GET', `${BASE}/segments`, true, ({ user }) => ({ segments: db.prepare('SELECT * FROM segments WHERE user_id = ? ORDER BY name').all(user.id).map((s) => ({ id: s.id, name: s.name, filter: J(s.filter, {}), count: resolveAudience(db, user.id, { type: 'segment', segment_id: s.id }).eligible.length })) }));
  route('POST', `${BASE}/segments`, true, ({ user, body }) => {
    const name = String(body.name ?? '').trim().slice(0, 80); if (!name) throw bad('Give the segment a name.');
    const f = body.filter ?? {};
    const filter = { tags: (f.tags ?? []).map((t) => String(t).trim().toLowerCase()).filter(Boolean).slice(0, 20), group_id: f.group_id ? Number(f.group_id) : undefined, email_status: f.email_status || undefined, company: f.company ? String(f.company).slice(0, 80) : undefined, search: f.search ? String(f.search).slice(0, 80) : undefined };
    const r = db.prepare('INSERT INTO segments (user_id, name, filter, created_at) VALUES (?,?,?,?)').run(user.id, name, JSON.stringify(filter), now());
    return { id: Number(r.lastInsertRowid) };
  });
  route('DELETE', `${BASE}/segments/(\\d+)`, true, ({ user, params }) => { own('segments', user, params[0], 'Segment'); db.prepare('DELETE FROM segments WHERE id = ?').run(Number(params[0])); return { ok: true }; });
  route('POST', `${BASE}/audience/preview`, true, ({ user, body }) => { const a = resolveAudience(db, user.id, body.audience ?? { type: 'all' }); return { recipients: a.eligible.length, selected: a.total, excluded: a.excluded, sample: a.eligible.slice(0, 5).map((c) => ({ name: c.name, email: c.email })) }; });

  route('GET', `${BASE}/suppressions`, true, ({ user }) => ({ suppressions: db.prepare('SELECT id, email, reason, source, created_at FROM email_suppressions WHERE user_id = ? ORDER BY id DESC LIMIT 1000').all(user.id) }));
  route('POST', `${BASE}/suppressions`, true, ({ user, body }) => {
    const emails = String(body.emails ?? body.email ?? '').split(/[\s,;]+/).map(normalizeEmail).filter(Boolean).slice(0, 5000);
    if (!emails.length) throw bad('Enter at least one valid email address.');
    const reason = ['manual', 'legal', 'invalid', 'spam_complaint'].includes(body.reason) ? body.reason : 'manual';
    let added = 0;
    for (const e of emails) added += db.prepare('INSERT OR IGNORE INTO email_suppressions (user_id, email, reason, source, created_at) VALUES (?,?,?,?,?)').run(user.id, e, reason, 'manual', now()).changes;
    audit_(user, 'suppression.add', 'suppression', '', null, { added });
    return { added };
  });
  route('DELETE', `${BASE}/suppressions/(\\d+)`, true, ({ user, params }) => {
    const s = own('email_suppressions', user, params[0], 'Entry');
    if (['unsubscribed', 'spam_complaint'].includes(s.reason)) throw new HttpError(409, 'Unsubscribes and complaints cannot be removed. The person asked not to be contacted.');
    db.prepare('DELETE FROM email_suppressions WHERE id = ?').run(s.id); audit_(user, 'suppression.remove', 'suppression', s.id, { email: s.email }); return { ok: true };
  });
  route('GET', `${BASE}/suppressions/export`, true, ({ user }) => ({ download: { name: 'suppression-list.csv', type: 'text/csv; charset=utf-8', data: ['email,reason,source,date', ...db.prepare('SELECT email, reason, source, created_at FROM email_suppressions WHERE user_id = ? ORDER BY id').all(user.id).map((r) => `${r.email},${r.reason},${r.source},${new Date(r.created_at).toISOString()}`)].join('\n') } }));

  route('GET', `${BASE}/settings`, true, ({ user }) => ({ settings: ctx.emailSettings(user.id) }));
  route('PUT', `${BASE}/settings`, true, ({ user, body }) => {
    const cur = ctx.emailSettings(user.id);
    const next = { ...cur };
    for (const k of ['sender_name', 'reply_to', 'footer_text']) if (body[k] !== undefined) next[k] = String(body[k]).slice(0, 300);
    if (body.sender_email !== undefined) { next.sender_email = body.sender_email ? normalizeEmail(body.sender_email) : ''; if (body.sender_email && !next.sender_email) throw bad('Enter a valid default sender email.'); }
    if (body.reply_to) { if (!normalizeEmail(body.reply_to)) throw bad('Enter a valid reply-to email.'); next.reply_to = normalizeEmail(body.reply_to); }
    if (body.default_smtp_id !== undefined) next.default_smtp_id = body.default_smtp_id ? own('smtp_servers', user, body.default_smtp_id, 'Server').id : null;
    if (body.tz) { try { new Intl.DateTimeFormat('en', { timeZone: body.tz }); next.tz = body.tz; } catch { throw bad('Unknown time zone.'); } }
    if (body.track_opens !== undefined) next.track_opens = body.track_opens ? 1 : 0;
    if (body.track_clicks !== undefined) next.track_clicks = body.track_clicks ? 1 : 0;
    if (body.cfg) next.cfg = { ...cur.cfg, ...body.cfg };
    const raw = J(db.prepare('SELECT json FROM email_settings WHERE user_id = ?').get(user.id)?.json, {});
    db.prepare('INSERT INTO email_settings (user_id, json) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET json = excluded.json').run(user.id, JSON.stringify({ ...raw, ...next }));
    audit_(user, 'settings.update', 'email_settings', user.id, cur, next);
    return { settings: next };
  });
  route('GET', `${BASE}/notifications`, true, ({ user }) => ({ unread: db.prepare('SELECT COUNT(*) n FROM email_notifications WHERE user_id = ? AND is_read = 0').get(user.id).n, notifications: db.prepare('SELECT * FROM email_notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(user.id) }));
  route('POST', `${BASE}/notifications/read`, true, ({ user }) => { db.prepare('UPDATE email_notifications SET is_read = 1 WHERE user_id = ?').run(user.id); return { ok: true }; });
  route('GET', `${BASE}/audit`, true, ({ user }) => ({ entries: db.prepare('SELECT id, actor, action, resource, resource_id, at FROM audit_logs WHERE user_id = ? ORDER BY id DESC LIMIT 200').all(user.id) }));

    /* ---------- managed sending: Outreachly sends for customers who do not want to run SMTP ---------- */
  // own_smtp_discount_pct: the flip side of managed sending. A customer who connects and verifies
  // their own SMTP server is costing Outreachly nothing to send for them, so they get a discount off
  // their plan price instead of a bill for managed sending — see pubUser() in server/app.js.
  const MANAGED_DEFAULTS = { enabled: false, price_per_1000_ngn: 3500, enterprise_discount_pct: 30, daily_per_customer: 1000, own_smtp_discount_pct: 10 };
  const managed = () => ({ ...MANAGED_DEFAULTS, ...(ctx.kvGet(db, 'managed_sending') ?? {}) });
  const isEnterprise = (user) => !!(user.plan_id && db.prepare('SELECT custom FROM plans WHERE id = ?').get(user.plan_id)?.custom);
  const monthStart = () => Date.parse(new Date(now()).toISOString().slice(0, 8) + '01T00:00:00Z');
  const managedUsed = (userId) => db.prepare("SELECT COUNT(*) n FROM email_recipients r JOIN smtp_servers s ON s.id = r.smtp_id WHERE r.user_id = ? AND s.user_id = 0 AND r.submitted_at >= ? AND r.status IN ('sent','delivered','bounced')").get(userId, monthStart()).n;
  route('GET', `${BASE}/managed`, true, ({ user }) => {
    const m = managed();
    const disc = isEnterprise(user) ? m.enterprise_discount_pct : 0;
    const price = Math.round(m.price_per_1000_ngn * (1 - disc / 100));
    const used = managedUsed(user.id);
    return { enabled: m.enabled && db.prepare('SELECT COUNT(*) n FROM smtp_servers WHERE user_id = 0 AND status = ? AND tested_ok = 1').get('active').n > 0, price_per_1000_ngn: price, list_price_per_1000_ngn: m.price_per_1000_ngn, discount_pct: disc, enterprise: isEnterprise(user), daily_limit: m.daily_per_customer, used_this_month: used, cost_this_month_ngn: Math.round((used / 1000) * price) };
  });
  route('GET', '/api/v1/admin/email/managed', 'admin', () => {
    const rows = db.prepare('SELECT * FROM smtp_servers WHERE user_id = 0 ORDER BY id').all();
    return { settings: managed(), servers: rows.map((s) => ({ ...pubServer(s), usage: serverUsage(db, s, now()) })),
      usage: db.prepare("SELECT u.email, COUNT(*) sent FROM email_recipients r JOIN smtp_servers s ON s.id = r.smtp_id JOIN users u ON u.id = r.user_id WHERE s.user_id = 0 AND r.submitted_at >= ? AND r.status IN ('sent','delivered','bounced') GROUP BY u.id ORDER BY sent DESC LIMIT 50").all(monthStart()) };
  });
  route('PUT', '/api/v1/admin/email/managed', 'admin', ({ user, body }) => {
    const cur = managed();
    const n = (v, lo, hi, d) => { const x = Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : d; };
    const next = { enabled: body.enabled === undefined ? cur.enabled : !!body.enabled, price_per_1000_ngn: n(body.price_per_1000_ngn, 0, 10000000, cur.price_per_1000_ngn), enterprise_discount_pct: n(body.enterprise_discount_pct, 0, 90, cur.enterprise_discount_pct), daily_per_customer: n(body.daily_per_customer, 1, 10000000, cur.daily_per_customer), own_smtp_discount_pct: n(body.own_smtp_discount_pct, 0, 90, cur.own_smtp_discount_pct) };
    ctx.kvSet(db, 'managed_sending', next); audit(user, 'admin.managed_settings', 'platform', '', cur, next); return { settings: next };
  });
  route('POST', '/api/v1/admin/email/managed/servers', 'admin', async ({ user, body }) => {
    const v = await readServer(body);
    const t = now();
    const r = db.prepare(`INSERT INTO smtp_servers (user_id, name, provider, host, port, encryption, auth, username, secret_enc, sender_name, sender_email, daily_limit, hourly_limit, min_gap, max_gap, weight, priority, status, created_at, updated_at)
      VALUES (0,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'testing',?,?)`).run(v.name, v.provider, v.host, v.port, v.encryption, v.auth, v.username, v.pass ? vault.seal(v.pass) : null, v.sender_name, v.sender_email, v.daily_limit, v.hourly_limit, v.min_gap, v.max_gap, v.weight, v.priority, t, t);
    audit(user, 'managed.server_create', 'smtp_server', r.lastInsertRowid, null, { host: v.host });
    return { id: Number(r.lastInsertRowid) };
  });
  const platformServer = (id) => { const s = db.prepare('SELECT * FROM smtp_servers WHERE id = ? AND user_id = 0').get(Number(id)); if (!s) throw new HttpError(404, 'Server not found.'); return s; };
  route('POST', '/api/v1/admin/email/managed/servers/(\\d+)/test', 'admin', async ({ params, body }) => {
    const s = platformServer(params[0]);
    const r = await testServer(null, s, vault.open(s.secret_enc), normalizeEmail(body.test_to) || undefined);
    db.prepare('UPDATE smtp_servers SET status=?, tested_ok=?, last_error=?, last_tested_at=? WHERE id=?').run(r.ok ? 'active' : r.status === 'auth_error' ? 'auth_error' : 'testing', r.ok ? 1 : 0, r.ok ? null : r.error ?? r.status, now(), s.id);
    return r;
  });
  route('POST', '/api/v1/admin/email/managed/servers/(\\d+)/(pause|activate)', 'admin', ({ params }) => {
    const s = platformServer(params[0]);
    if (params[1] === 'activate' && !s.tested_ok) throw bad('Test the connection first.');
    db.prepare('UPDATE smtp_servers SET status = ? WHERE id = ?').run(params[1] === 'pause' ? 'paused' : 'active', s.id); return { ok: true };
  });
  route('DELETE', '/api/v1/admin/email/managed/servers/(\\d+)', 'admin', ({ params }) => { platformServer(params[0]); db.prepare('DELETE FROM smtp_servers WHERE id = ?').run(Number(params[0])); return { ok: true }; });

  /* ---------- files: images for the editor, attachments for campaigns ---------- */
  const MAGIC = { png: (b) => b[0] === 0x89 && b[1] === 0x50, jpg: (b) => b[0] === 0xff && b[1] === 0xd8, jpeg: (b) => b[0] === 0xff && b[1] === 0xd8, gif: (b) => b.slice(0, 3).toString() === 'GIF', webp: (b) => b.slice(8, 12).toString() === 'WEBP', pdf: (b) => b.slice(0, 4).toString() === '%PDF', docx: (b) => b[0] === 0x50 && b[1] === 0x4b, xlsx: (b) => b[0] === 0x50 && b[1] === 0x4b, csv: (b) => !b.includes(0) };
  const MIME_BY = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv' };
  const dataDir = path.resolve(env.DATA_DIR || 'data', 'files');
  route('POST', `${BASE}/files`, true, ({ user, body }) => {
    const kind = body.kind === 'attachment' ? 'attachment' : 'image';
    const name = String(body.name ?? 'file').replace(/[^\w. -]+/g, '_').slice(0, 100);
    const ext = (name.split('.').pop() ?? '').toLowerCase();
    const L = emailLimits(db);
    const allowed = kind === 'image' ? ['png', 'jpg', 'jpeg', 'gif', 'webp'] : L.attachment_types;
    if (!allowed.includes(ext) || !MIME_BY[ext]) throw bad(`That file type is not allowed. Allowed: ${allowed.join(', ')}.`);
    const data = Buffer.from(String(body.data ?? ''), 'base64');
    if (!data.length) throw bad('The file is empty.');
    const maxMb = kind === 'image' ? L.max_image_mb : L.max_attachment_mb;
    if (data.length > maxMb * 1048576) throw bad(`That file is larger than ${maxMb} MB.${kind === 'attachment' ? ' For large files, add a download link instead.' : ''}`);
    if (!MAGIC[ext]?.(data)) throw bad('The file contents do not match its type.');
    const head = data.toString('latin1');
    if (head.includes('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR') || (['docx', 'xlsx'].includes(ext) && head.includes('vbaProject.bin'))) throw bad('This file was blocked because it may contain harmful content.');
    const used = db.prepare('SELECT COALESCE(SUM(size),0) n FROM email_files WHERE user_id = ?').get(user.id).n;
    if (used + data.length > ctx.quota(user).storage_mb * 1048576) throw new HttpError(402, `You have used your ${ctx.quota(user).storage_mb} MB of file storage. Delete files you no longer need, or upgrade your plan.`);
    mkdirSync(dataDir, { recursive: true });
    const key = randomBytes(12).toString('hex');
    const file = path.join(dataDir, `${key}.${ext}`);
    writeFileSync(file, data);
    const r = db.prepare('INSERT INTO email_files (user_id, kind, name, type, size, path, created_at) VALUES (?,?,?,?,?,?,?)').run(user.id, kind, name, MIME_BY[ext], data.length, file, now());
    return { id: Number(r.lastInsertRowid), name, size: data.length, ...(kind === 'image' ? { url: `${baseUrl}/files/${key}.${ext}` } : {}) };
  });
  route('GET', `${BASE}/files`, true, ({ user, query }) => ({ files: db.prepare('SELECT id, kind, name, type, size, created_at, path FROM email_files WHERE user_id = ? AND kind = ? ORDER BY id DESC LIMIT 200').all(user.id, query.get('kind') === 'attachment' ? 'attachment' : 'image').map((f) => ({ id: f.id, name: f.name, size: f.size, created_at: f.created_at, ...(f.kind === 'image' ? { url: `${baseUrl}/files/${path.basename(f.path)}` } : {}) })) }));
  route('DELETE', `${BASE}/files/(\\d+)`, true, ({ user, params }) => {
    const f = own('email_files', user, params[0], 'File');
    if (db.prepare("SELECT 1 x FROM email_campaigns WHERE user_id = ? AND status IN ('sending','scheduled','paused') AND attachments LIKE ?").get(user.id, `%${f.id}%`)) throw new HttpError(409, 'A running campaign is using this file.');
    try { unlinkSync(f.path); } catch { /* already gone */ }
    db.prepare('DELETE FROM email_files WHERE id = ?').run(f.id); return { ok: true };
  });
  route('GET', '/files/([a-f0-9]{24}\\.(?:png|jpg|jpeg|gif|webp))', false, ({ params }) => {
    const ext = params[0].split('.').pop();
    return { binary: { file: path.join(dataDir, params[0]), type: MIME_BY[ext] } };
  });
  void renderVars; void contactVars; void expandSpintax; void notify;
}
