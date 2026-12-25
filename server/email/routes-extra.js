import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { renderBlocks, defaultBlock } from '../../public/email-blocks.js';
import { TEMPLATE_DESIGNS } from '../../public/email-templates.js';
import { parseCsv, normalizeEmail, localDate } from '../util.js';
import { kvGet, kvSet, emailLimits, EMAIL_LIMIT_DEFAULTS } from './schema.js';
import { checkSpf, checkDkim, checkDmarc, verifyAddress, realResolver, cleanDomain } from './dnscheck.js';
import { suppress, notify, campaignStats } from './engine.js';
import { classifyBounce } from '../smtp.js';
import { sanitizeHtml, htmlToText } from './text.js';
import { TEMPLATE_CATEGORIES } from './routes.js';

const J = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
const BOT_UA = /(barracuda|mimecast|proofpoint|symantec|trend ?micro|forcepoint|sophos|fireeye|safelinks|bitdefender|curl|python-requests|wget|go-http-client|java\/|libwww|headless|scanner|bot\b|crawler|spider|postmaster)/i;
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

/** Starter templates: one per category, built from the same blocks the editor uses. */
const TPL_VERSION = '2';
export function seedTemplates(db, now = Date.now()) {
  if (kvGet(db, 'tpl_seed') === TPL_VERSION && db.prepare('SELECT COUNT(*) n FROM email_templates WHERE is_shared = 1').get().n) return;
  db.prepare('DELETE FROM email_templates WHERE is_shared = 1').run();
  const ins = db.prepare('INSERT INTO email_templates (user_id, name, description, category, subject, preview_text, blocks, html, text, is_shared, created_by, created_at, updated_at) VALUES (NULL,?,?,?,?,?,?,?,?,1,?,?,?)');
  for (const t of TEMPLATE_DESIGNS) {
    const html = sanitizeHtml(renderBlocks(t.blocks, { ...t.theme, preview: t.preview }));
    ins.run(`${t.category} starter`, `A designed ${t.category.toLowerCase()} email you can edit.`, t.category, t.subject, t.preview, JSON.stringify({ blocks: t.blocks, theme: t.theme }), html, htmlToText(html), 'Outreachly', now, now);
  }
  kvSet(db, 'tpl_seed', TPL_VERSION);
}

export function registerEmailExtra(ctx) {
  const { db, route, HttpError, bad, now, env, baseUrl, tx } = ctx;
  const BASE = '/api/v1/email';
  const resolver = ctx.resolver ?? realResolver;
  const audit = ctx.audit;
  const csv = (rows) => rows.map((r) => r.map((v) => { const s = String(v ?? ''); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""')}"` : s; }).join(',')).join('\n');

  /* ---------- public: tracking pixel, tracked links, unsubscribe ---------- */
  const recipientByToken = (t) => db.prepare('SELECT * FROM email_recipients WHERE token = ?').get(t);
  const addEvent = (r, type, data, bot = 0, ext = null) => db.prepare('INSERT OR IGNORE INTO email_events (user_id, campaign_id, recipient_id, type, source, data, ext_id, bot, at) VALUES (?,?,?,?,?,?,?,?,?)').run(r.user_id, r.campaign_id, r.id, type, 'tracking', data ? JSON.stringify(data) : null, ext, bot, now());
  route('GET', '/t/o/([a-f0-9]{24})\\.gif', false, ({ params, req }) => {
    const r = recipientByToken(params[0]);
    if (r) {
      const ua = String(req.headers['user-agent'] ?? '');
      const bot = BOT_UA.test(ua) || (r.submitted_at && now() - r.submitted_at < 2000) ? 1 : 0;
      addEvent(r, 'open', { ua: ua.slice(0, 120) }, bot);
    }
    return { binary: { data: GIF, type: 'image/gif' } };
  });
  route('GET', '/t/c/([a-f0-9]{24})/(\\d+)', false, ({ params, req }) => {
    const r = recipientByToken(params[0]);
    const link = r && db.prepare('SELECT url FROM email_links WHERE id = ? AND campaign_id = ?').get(Number(params[1]), r.campaign_id);
    if (!link) throw new HttpError(404, 'This link is no longer available.');
    const ua = String(req.headers['user-agent'] ?? '');
    const bot = BOT_UA.test(ua) || (r.submitted_at && now() - r.submitted_at < 3000) ? 1 : 0;
    addEvent(r, 'click', { link: Number(params[1]), ua: ua.slice(0, 120) }, bot);
    return { redirect: link.url };
  });

  const unsubscribe = (token) => {
    const c = db.prepare('SELECT * FROM contacts WHERE unsub_token = ?').get(token);
    if (!c) return false;
    db.prepare('UPDATE contacts SET opted_out_at = COALESCE(opted_out_at, ?) WHERE id = ?').run(now(), c.id);
    if (c.email) suppress(db, c.user_id, c.email, 'unsubscribed', 'link', now());
    const r = db.prepare('SELECT * FROM email_recipients WHERE contact_id = ? ORDER BY id DESC LIMIT 1').get(c.id);
    if (r && !db.prepare("SELECT 1 x FROM email_events WHERE recipient_id = ? AND type = 'unsubscribe'").get(r.id)) addEvent(r, 'unsubscribe', null);
    return true;
  };
  const page = (title, msg, form = '') => ({ page: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><link rel="stylesheet" href="/tokens.css"><link rel="stylesheet" href="/styles.css"></head><body class="center"><main class="card narrow"><h1 class="h2">${title}</h1><p class="muted">${msg}</p>${form}</main></body></html>` });
  // A link click only asks for confirmation, so mail scanners that open links cannot unsubscribe people by accident.
  route('GET', '/u/([a-f0-9]{32})', false, ({ params }) => {
    if (!db.prepare('SELECT 1 x FROM contacts WHERE unsub_token = ?').get(params[0])) return page('Link not found', 'This unsubscribe link is not valid.');
    return page('Unsubscribe', 'Confirm that you no longer want to receive emails from this sender.', `<form method="post" action="/u/${params[0]}" style="margin-top:16px"><button class="btn" type="submit">Unsubscribe me</button></form>`);
  });
  route('POST', '/u/([a-f0-9]{32})', false, ({ params }) => (unsubscribe(params[0]) ? page('You have been unsubscribed', 'You will not receive any more emails from this sender.') : page('Link not found', 'This unsubscribe link is not valid.')));

  /* ---------- provider webhooks (PRD 31) ---------- */
  const userSecret = (userId) => {
    const row = db.prepare('SELECT json FROM email_settings WHERE user_id = ?').get(userId);
    const s = J(row?.json, {});
    if (s.webhook_secret) return s.webhook_secret;
    const secret = randomBytes(16).toString('hex');
    db.prepare('INSERT INTO email_settings (user_id, json) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET json = ?').run(userId, JSON.stringify({ ...s, webhook_secret: secret }), JSON.stringify({ ...s, webhook_secret: secret }));
    return secret;
  };
  const stripId = (v) => String(v ?? '').replace(/^<|>$/g, '').split('@')[0].trim();
  /** Map provider payloads to one internal shape: {provider, id, type, bounce, message_id, email, reason}. */
  function normalizeEvents(p) {
    const out = [];
    const list = Array.isArray(p) ? p : [p];
    for (const e of list) {
      if (!e || typeof e !== 'object') continue;
      if (e['event-data']) { // Mailgun
        const d = e['event-data'];
        const t = { delivered: 'delivered', failed: d.severity === 'temporary' ? 'deferred' : 'bounce', complained: 'complaint', rejected: 'bounce' }[d.event];
        if (t) out.push({ provider: 'mailgun', id: d.id, type: t, bounce: d.severity === 'temporary' ? 'soft' : 'hard', message_id: d.message?.headers?.['message-id'], email: d.recipient, reason: d['delivery-status']?.message ?? d['delivery-status']?.description });
      } else if (e.Type === 'Notification' && typeof e.Message === 'string') { // SES via SNS
        const m = J(e.Message, {});
        const type = { Delivery: 'delivered', Bounce: 'bounce', Complaint: 'complaint' }[m.notificationType ?? m.eventType];
        if (type) for (const r of m.bounce?.bouncedRecipients ?? m.complaint?.complainedRecipients ?? m.delivery?.recipients?.map((x) => ({ emailAddress: x })) ?? [{}]) out.push({ provider: 'ses', id: `${m.mail?.messageId}:${r.emailAddress}:${type}`, type, bounce: m.bounce?.bounceType === 'Permanent' ? 'hard' : 'soft', message_id: m.mail?.messageId, email: r.emailAddress, reason: r.diagnosticCode });
      } else if (e.RecordType) { // Postmark
        const type = { Delivery: 'delivered', Bounce: 'bounce', SpamComplaint: 'complaint' }[e.RecordType];
        if (type) out.push({ provider: 'postmark', id: String(e.ID ?? e.MessageID + type), type, bounce: /Hard|BadEmail|Blocked/i.test(e.Type ?? '') ? 'hard' : 'soft', message_id: e.MessageID, email: e.Email ?? e.Recipient, reason: e.Description });
      } else if (e.sg_message_id || (e.event && e.sg_event_id)) { // SendGrid
        const type = { delivered: 'delivered', bounce: 'bounce', dropped: 'bounce', spamreport: 'complaint', deferred: 'deferred' }[e.event];
        if (type) out.push({ provider: 'sendgrid', id: e.sg_event_id, type, bounce: e.type === 'blocked' ? 'soft' : 'hard', message_id: e['smtp-id'] ?? e.sg_message_id, email: e.email, reason: e.reason });
      } else if (e['message-id'] && e.event) { // Brevo
        const type = { delivered: 'delivered', hard_bounce: 'bounce', soft_bounce: 'bounce', blocked: 'bounce', invalid_email: 'bounce', spam: 'complaint', complaint: 'complaint' }[e.event];
        if (type) out.push({ provider: 'brevo', id: `${e['message-id']}:${e.event}:${e.email}`, type, bounce: e.event === 'hard_bounce' || e.event === 'invalid_email' ? 'hard' : 'soft', message_id: e['message-id'], email: e.email, reason: e.reason });
      } else if (e.event) { // generic: {event, message_id, email, bounce_type, reason, id}
        const type = { delivered: 'delivered', bounce: 'bounce', bounced: 'bounce', complaint: 'complaint', deferred: 'deferred' }[String(e.event).toLowerCase()];
        if (type) out.push({ provider: 'generic', id: e.id, type, bounce: e.bounce_type === 'soft' ? 'soft' : 'hard', message_id: e.message_id, email: e.email, reason: e.reason });
      }
    }
    return out;
  }
  function applyEvent(userId, ev) {
    const bare = String(ev.message_id ?? '').replace(/^<|>$/g, '');
    const ids = [...new Set([ev.message_id, bare, bare && `<${bare}>`, bare && stripId(bare)].filter(Boolean))];
    const r = ids.length ? db.prepare(`SELECT * FROM email_recipients WHERE user_id = ? AND (message_id IN (${ids.map(() => '?').join(',')}) OR provider_id IN (${ids.map(() => '?').join(',')})) ${ev.email ? 'AND email = ?' : ''} LIMIT 1`).get(userId, ...ids, ...ids, ...(ev.email ? [String(ev.email).toLowerCase()] : [])) : null;
    if (!r) return 'unmatched';
    const ext = ev.id ? `${ev.provider}:${ev.id}:${ev.type}` : null;
    const t = now();
    const ins = db.prepare('INSERT OR IGNORE INTO email_events (user_id, campaign_id, recipient_id, type, source, data, ext_id, bot, at) VALUES (?,?,?,?,?,?,?,0,?)').run(userId, r.campaign_id, r.id, ev.type, ev.provider, JSON.stringify({ reason: String(ev.reason ?? '').slice(0, 200), bounce: ev.bounce }), ext, t);
    if (!ins.changes && ext) return 'duplicate';
    if (ev.type === 'delivered') db.prepare("UPDATE email_recipients SET delivered_at = COALESCE(delivered_at, ?), status = CASE WHEN status = 'sent' THEN 'delivered' ELSE status END WHERE id = ?").run(t, r.id);
    else if (ev.type === 'bounce') {
      const cls = classifyBounce(ev.bounce === 'hard' ? 550 : 450, ev.reason);
      const hard = ev.bounce === 'hard' || cls.type === 'hard';
      db.prepare("UPDATE email_recipients SET status='bounced', bounced_at=?, bounce_type=?, bounce_reason=?, error=? WHERE id=?").run(t, hard ? 'hard' : 'soft', cls.reason, String(ev.reason ?? '').slice(0, 300), r.id);
      if (hard) { suppress(db, userId, r.email, 'hard_bounce', ev.provider, t); db.prepare("UPDATE contacts SET email_status = 'invalid' WHERE id = ?").run(r.contact_id); }
    } else if (ev.type === 'complaint') {
      suppress(db, userId, r.email, 'spam_complaint', ev.provider, t);
      db.prepare('UPDATE contacts SET opted_out_at = COALESCE(opted_out_at, ?) WHERE id = ?').run(t, r.contact_id);
    }
    return 'ok';
  }
  route('POST', '/api/v1/webhooks/email/([a-f0-9]{32})', false, ({ params, raw, req }) => {
    const owner = db.prepare('SELECT user_id FROM email_settings WHERE json LIKE ?').get(`%"webhook_secret":"${params[0]}"%`);
    if (!owner) throw new HttpError(401, 'Unknown webhook address.');
    let payload;
    try { payload = JSON.parse(raw); } catch { throw bad('Invalid JSON.'); }
    // Mailgun adds its own signature. When a signing key is configured it must match.
    const mg = payload?.signature;
    if (env.MAILGUN_SIGNING_KEY && mg) {
      const good = createHmac('sha256', env.MAILGUN_SIGNING_KEY).update(String(mg.timestamp) + String(mg.token)).digest('hex');
      const a = Buffer.from(good), b = Buffer.from(String(mg.signature ?? ''));
      if (a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError(401, 'Bad signature.');
    }
    const events = normalizeEvents(payload);
    const res = { processed: 0, duplicates: 0, unmatched: 0 };
    for (const ev of events.slice(0, 1000)) { const r = applyEvent(owner.user_id, ev); if (r === 'ok') res.processed++; else if (r === 'duplicate') res.duplicates++; else res.unmatched++; }
    void req;
    return res;
  });
  route('GET', `${BASE}/webhook`, true, ({ user }) => ({ url: `${baseUrl}/api/v1/webhooks/email/${userSecret(user.id)}`, providers: ['SendGrid', 'Mailgun', 'Postmark', 'Brevo', 'Amazon SES (via SNS)', 'Generic JSON'] }));

  /* ---------- email verification (PRD 14) ---------- */
  const countsOf = (rows) => { const c = { valid: 0, invalid: 0, risky: 0, disposable: 0, role: 0, unknown: 0 }; for (const r of rows) c[r.status] = (c[r.status] ?? 0) + 1; return c; };
  route('POST', `${BASE}/verification/jobs`, true, async ({ user, body }) => {
    let emails = [], source = 'list';
    const max = emailLimits(db).max_verify_per_job;
    if (body.csv) {
      const rows = parseCsv(String(body.csv).slice(0, 3_000_000));
      const head = rows[0]?.map((h) => h.trim().toLowerCase()) ?? [];
      let col = body.column != null && body.column !== '' ? (Number.isInteger(Number(body.column)) ? Number(body.column) : head.indexOf(String(body.column).toLowerCase())) : head.findIndex((h) => h.includes('email'));
      let data = rows;
      if (col >= 0 && head.some((h) => h.includes('email') || h === String(body.column ?? '').toLowerCase())) data = rows.slice(1);
      else if (col < 0) col = rows[0]?.findIndex((v) => /@/.test(v)) ?? 0;
      emails = data.map((r) => r[col]).filter(Boolean); source = 'csv';
    } else if (body.source === 'contacts') {
      const f = body.group_id ? ' AND group_id = ?' : '';
      emails = db.prepare(`SELECT email FROM contacts WHERE user_id = ? AND email IS NOT NULL${f}`).all(...(body.group_id ? [user.id, Number(body.group_id)] : [user.id])).map((r) => r.email); source = 'contacts';
    } else emails = (Array.isArray(body.emails) ? body.emails : String(body.emails ?? '').split(/[\s,;]+/)).filter(Boolean);
    emails = [...new Set(emails.map((e) => String(e).trim().toLowerCase()))];
    if (!emails.length) throw bad('No email addresses found.');
    const mStart = Date.parse(new Date(now()).toISOString().slice(0, 8) + '01T00:00:00Z');
    const vUsed = db.prepare('SELECT COALESCE(SUM(total),0) n FROM verify_jobs WHERE user_id = ? AND created_at >= ?').get(user.id, mStart).n;
    if (vUsed + emails.length > ctx.quota(user).verify_monthly) throw new HttpError(402, `This would go over your plan's ${ctx.quota(user).verify_monthly.toLocaleString('en-NG')} address checks a month. You have used ${vUsed.toLocaleString('en-NG')}.`);
    if (emails.length > max) throw bad(`A single job can check up to ${max.toLocaleString('en-NG')} addresses.`);
    const suppressed = new Set(db.prepare('SELECT email FROM email_suppressions WHERE user_id = ?').all(user.id).map((r) => r.email));
    const cache = new Map(), results = [];
    for (let i = 0; i < emails.length; i += 20) results.push(...await Promise.all(emails.slice(i, i + 20).map((e) => verifyAddress(e, { r: resolver, cache, suppressed }))));
    const counts = countsOf(results);
    const t = now();
    if (body.apply) {
      const up = db.prepare('UPDATE contacts SET email_status = ?, email_verified_at = ? WHERE user_id = ? AND email = ?');
      tx(db, () => { for (const r of results) up.run(r.status, t, user.id, r.email); });
    }
    const info = db.prepare('INSERT INTO verify_jobs (user_id, source, total, counts, results, created_at) VALUES (?,?,?,?,?,?)').run(user.id, source, results.length, JSON.stringify(counts), JSON.stringify(results), t);
    audit(user, 'verification.run', 'verify_job', info.lastInsertRowid, null, { total: results.length });
    return { id: Number(info.lastInsertRowid), total: results.length, counts, applied: !!body.apply };
  });
  route('GET', `${BASE}/verification/jobs`, true, ({ user }) => ({ jobs: db.prepare('SELECT id, source, total, counts, status, created_at FROM verify_jobs WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(user.id).map((j) => ({ ...j, counts: J(j.counts, {}) })) }));
  route('GET', `${BASE}/verification/jobs/(\\d+)`, true, ({ user, params }) => {
    const j = db.prepare('SELECT * FROM verify_jobs WHERE id = ? AND user_id = ?').get(Number(params[0]), user.id);
    if (!j) throw new HttpError(404, 'Job not found.');
    return { job: { id: j.id, source: j.source, total: j.total, counts: J(j.counts, {}), status: j.status, created_at: j.created_at }, results: J(j.results, []).slice(0, 200) };
  });
  route('GET', `${BASE}/verification/jobs/(\\d+)/report`, true, ({ user, params }) => {
    const j = db.prepare('SELECT * FROM verify_jobs WHERE id = ? AND user_id = ?').get(Number(params[0]), user.id);
    if (!j) throw new HttpError(404, 'Job not found.');
    const when = new Date(j.created_at).toISOString();
    return { download: { name: `verification-${j.id}.csv`, type: 'text/csv; charset=utf-8', data: csv([['email', 'status', 'reason', 'checked_at', 'source'], ...J(j.results, []).map((r) => [r.email, r.status, r.reason, when, 'dns-check'])]) } };
  });
  route('POST', `${BASE}/verification/jobs/(\\d+)/apply`, true, ({ user, params }) => {
    const j = db.prepare('SELECT * FROM verify_jobs WHERE id = ? AND user_id = ?').get(Number(params[0]), user.id);
    if (!j) throw new HttpError(404, 'Job not found.');
    const up = db.prepare('UPDATE contacts SET email_status = ?, email_verified_at = ? WHERE user_id = ? AND email = ?');
    let n = 0; tx(db, () => { for (const r of J(j.results, [])) n += up.run(r.status, now(), user.id, r.email).changes; });
    return { updated: n };
  });

  /* ---------- deliverability (PRD 15) ---------- */
  const saveCheck = (user, kind, res, selector) => {
    const d = res.domain; if (!d || res.status === 'error') return;
    const row = db.prepare('SELECT id FROM domain_checks WHERE user_id = ? AND domain = ?').get(user.id, d);
    if (row) db.prepare(`UPDATE domain_checks SET ${kind} = ?, selector = COALESCE(?, selector), checked_at = ? WHERE id = ?`).run(JSON.stringify(res), selector ?? null, now(), row.id);
    else db.prepare(`INSERT INTO domain_checks (user_id, domain, selector, ${kind}, checked_at) VALUES (?,?,?,?,?)`).run(user.id, d, selector ?? null, JSON.stringify(res), now());
  };
  route('POST', `${BASE}/deliverability/spf/check`, true, async ({ user, body }) => { const r = await checkSpf(body.domain, resolver); saveCheck(user, 'spf', r); return r; });
  route('POST', `${BASE}/deliverability/dkim/check`, true, async ({ user, body }) => { const r = await checkDkim(body.domain, body.selector, resolver); saveCheck(user, 'dkim', r, body.selector); return r; });
  route('POST', `${BASE}/deliverability/dmarc/check`, true, async ({ user, body }) => { const r = await checkDmarc(body.domain, resolver); saveCheck(user, 'dmarc', r); return r; });
  route('GET', `${BASE}/deliverability/domains`, true, ({ user }) => ({ domains: db.prepare('SELECT * FROM domain_checks WHERE user_id = ? ORDER BY checked_at DESC').all(user.id).map((d) => ({ domain: d.domain, selector: d.selector, spf: J(d.spf, null), dkim: J(d.dkim, null), dmarc: J(d.dmarc, null), checked_at: d.checked_at })) }));
  route('GET', `${BASE}/deliverability/health`, true, ({ user }) => {
    const since = now() - 30 * 86400000;
    const r = db.prepare("SELECT COALESCE(SUM(status IN ('sent','delivered','bounced')),0) sent, COALESCE(SUM(status='bounced' AND bounce_type='hard'),0) hard, COALESCE(SUM(status='bounced' AND bounce_type='soft'),0) soft FROM email_recipients WHERE user_id = ? AND submitted_at > ?").get(user.id, since);
    const complaints = db.prepare("SELECT COUNT(*) n FROM email_events WHERE user_id = ? AND type = 'complaint' AND at > ?").get(user.id, since).n;
    const servers = db.prepare('SELECT id, name, status, last_error FROM smtp_servers WHERE user_id = ?').all(user.id);
    const sup = db.prepare('SELECT reason, COUNT(*) n FROM email_suppressions WHERE user_id = ? AND created_at > ? GROUP BY reason').all(user.id, since);
    const domains = db.prepare('SELECT * FROM domain_checks WHERE user_id = ?').all(user.id).map((d) => ({ domain: d.domain, spf: J(d.spf, null)?.status ?? 'unchecked', dkim: J(d.dkim, null)?.status ?? 'unchecked', dmarc: J(d.dmarc, null)?.status ?? 'unchecked' }));
    const warnings = [];
    const senders = [...new Set(db.prepare('SELECT sender_email FROM smtp_servers WHERE user_id = ?').all(user.id).map((s) => s.sender_email.split('@')[1].toLowerCase()))];
    for (const d of senders) {
      const x = domains.find((y) => y.domain === d);
      if (!x) warnings.push({ level: 'info', text: `${d} has not been checked yet. Run the SPF, DKIM and DMARC checks.` });
      else {
        if (x.spf !== 'pass') warnings.push({ level: x.spf === 'missing' ? 'danger' : 'warning', text: x.spf === 'missing' ? `SPF record missing for ${d}.` : `SPF for ${d} needs attention.` });
        if (x.dkim !== 'pass') warnings.push({ level: x.dkim === 'unchecked' ? 'info' : 'warning', text: x.dkim === 'missing' ? `DKIM not configured for ${d}.` : x.dkim === 'unchecked' ? `Check DKIM for ${d} using the selector from your provider.` : `DKIM for ${d} needs attention.` });
        if (x.dmarc !== 'pass') warnings.push({ level: x.dmarc === 'missing' ? 'warning' : 'info', text: x.dmarc === 'missing' ? `DMARC record missing for ${d}.` : `DMARC for ${d} could be stronger.` });
      }
    }
    const hardRate = r.sent ? (r.hard / r.sent) * 100 : 0, compRate = r.sent ? (complaints / r.sent) * 100 : 0;
    if (r.sent >= 20 && hardRate > 2) warnings.push({ level: 'danger', text: `High hard-bounce rate (${hardRate.toFixed(1)}%). Verify your list before sending again.` });
    if (r.sent >= 20 && compRate > 0.1) warnings.push({ level: 'danger', text: `High complaint rate (${compRate.toFixed(2)}%). Review who you are emailing.` });
    for (const s of servers) if (['auth_error', 'restricted', 'unavailable'].includes(s.status)) warnings.push({ level: 'danger', text: `SMTP server "${s.name}": ${s.status === 'auth_error' ? 'login failed' : s.status === 'restricted' ? 'provider restriction' : 'unavailable'}. ${s.last_error ?? ''}`.trim() });
    return { period_days: 30, sent: r.sent, hard_bounces: r.hard, soft_bounces: r.soft, hard_bounce_rate: Math.round(hardRate * 100) / 100, complaints, complaint_rate: Math.round(compRate * 1000) / 1000, servers: servers.map((s) => ({ id: s.id, name: s.name, status: s.status, last_error: s.last_error })), suppression_activity: sup, domains, warnings, note: 'Passing SPF, DKIM and DMARC helps, but it does not guarantee inbox placement.' };
  });

  /* ---------- analytics (simple, PRD 5 and 16) ---------- */
  const rangeOf = (q) => {
    const d = q.get('range'); const to = q.get('to') ? Date.parse(q.get('to')) + 86400000 : now(); const days = { today: 1, yesterday: 1, '7': 7, '30': 30, '90': 90 }[d] ?? 30;
    let from = q.get('from') ? Date.parse(q.get('from')) : to - days * 86400000;
    let end = to;
    if (d === 'today') { from = Date.parse(localDate(now(), 'Africa/Lagos')) - 3600000; end = now() + 1; }
    if (d === 'yesterday') { end = Date.parse(localDate(now(), 'Africa/Lagos')) - 3600000; from = end - 86400000; }
    return { from: Number.isFinite(from) ? from : to - 30 * 86400000, to: end };
  };
  route('GET', `${BASE}/analytics/overview`, true, ({ user, query }) => {
    const { from, to } = rangeOf(query);
    const one = (sql, ...a) => db.prepare(sql).get(...a).n;
    const sent = one("SELECT COUNT(*) n FROM email_recipients WHERE user_id = ? AND submitted_at BETWEEN ? AND ? AND status IN ('sent','delivered','bounced')", user.id, from, to);
    const ev = (t) => one('SELECT COUNT(DISTINCT recipient_id) n FROM email_events WHERE user_id = ? AND type = ? AND bot = 0 AND at BETWEEN ? AND ?', user.id, t, from, to);
    const delivered = one('SELECT COUNT(*) n FROM email_recipients WHERE user_id = ? AND delivered_at BETWEEN ? AND ?', user.id, from, to);
    const bounces = one("SELECT COUNT(*) n FROM email_recipients WHERE user_id = ? AND status = 'bounced' AND submitted_at BETWEEN ? AND ?", user.id, from, to);
    const dayExpr = "strftime('%Y-%m-%d', %s/1000 + 3600, 'unixepoch')";
    const bucket = (sql) => Object.fromEntries(db.prepare(sql).all(user.id, from, to).map((r) => [r.d, r.n]));
    const s1 = bucket(`SELECT ${dayExpr.replace('%s', 'submitted_at')} d, COUNT(*) n FROM email_recipients WHERE user_id = ? AND submitted_at BETWEEN ? AND ? AND status IN ('sent','delivered','bounced') GROUP BY d`);
    const bnc = bucket(`SELECT ${dayExpr.replace('%s', 'bounced_at')} d, COUNT(*) n FROM email_recipients WHERE user_id = ? AND bounced_at BETWEEN ? AND ? GROUP BY d`);
    const op = bucket(`SELECT ${dayExpr.replace('%s', 'at')} d, COUNT(DISTINCT recipient_id) n FROM email_events WHERE user_id = ? AND type='open' AND bot=0 AND at BETWEEN ? AND ? GROUP BY d`);
    const cl = bucket(`SELECT ${dayExpr.replace('%s', 'at')} d, COUNT(DISTINCT recipient_id) n FROM email_events WHERE user_id = ? AND type='click' AND bot=0 AND at BETWEEN ? AND ? GROUP BY d`);
    const days = []; for (let t = from; t < to && days.length < 92; t += 86400000) days.push(new Date(t + 3600000).toISOString().slice(0, 10));
    const campaigns = db.prepare("SELECT id, name, status, started_at FROM email_campaigns WHERE user_id = ? AND started_at IS NOT NULL ORDER BY started_at DESC LIMIT 8").all(user.id).map((c) => ({ ...c, stats: campaignStats(db, c.id) }));
    const smtp = db.prepare("SELECT s.id, s.name, s.daily_limit, COUNT(r.id) sent, COALESCE(SUM(r.status='bounced'),0) bounced FROM smtp_servers s LEFT JOIN email_recipients r ON r.smtp_id = s.id AND r.submitted_at BETWEEN ? AND ? WHERE s.user_id = ? GROUP BY s.id").all(from, to, user.id);
    const base = delivered || sent - bounces;
    const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
    return {
      range: { from, to },
      totals: {
        contacts: one("SELECT COUNT(*) n FROM contacts WHERE user_id = ? AND email IS NOT NULL AND opted_in = 1 AND opted_out_at IS NULL AND email NOT IN (SELECT email FROM email_suppressions WHERE user_id = ?)", user.id, user.id),
        sent, delivered, opens: ev('open'), clicks: ev('click'), bounces, unsubscribes: ev('unsubscribe'),
        active_campaigns: one("SELECT COUNT(*) n FROM email_campaigns WHERE user_id = ? AND status = 'sending'", user.id), scheduled_campaigns: one("SELECT COUNT(*) n FROM email_campaigns WHERE user_id = ? AND status = 'scheduled'", user.id),
        smtp_servers: one("SELECT COUNT(*) n FROM smtp_servers WHERE user_id = ? AND status = 'active'", user.id), smtp_total: one('SELECT COUNT(*) n FROM smtp_servers WHERE user_id = ?', user.id),
      },
      rates: { open: pct(ev('open'), base), click: pct(ev('click'), base), bounce: pct(bounces, sent), delivery: pct(delivered, sent) },
      series: days.map((d) => ({ day: d, sent: s1[d] ?? 0, bounces: bnc[d] ?? 0, opens: op[d] ?? 0, clicks: cl[d] ?? 0 })),
      campaigns, smtp,
      recent: db.prepare("SELECT id, name, status, started_at, created_at FROM email_campaigns WHERE user_id = ? ORDER BY COALESCE(started_at, created_at) DESC LIMIT 6").all(user.id),
    };
  });
  route('GET', `${BASE}/analytics/campaigns`, true, ({ user }) => ({ campaigns: db.prepare("SELECT id, name, status, started_at FROM email_campaigns WHERE user_id = ? AND started_at IS NOT NULL ORDER BY started_at DESC LIMIT 50").all(user.id).map((c) => ({ ...c, stats: campaignStats(db, c.id) })) }));
  route('GET', `${BASE}/analytics/smtp`, true, ({ user }) => ({ servers: db.prepare("SELECT s.id, s.name, s.status, s.daily_limit, COUNT(r.id) sent, COALESCE(SUM(r.status='bounced'),0) bounced, COALESCE(SUM(r.delivered_at IS NOT NULL),0) delivered FROM smtp_servers s LEFT JOIN email_recipients r ON r.smtp_id = s.id WHERE s.user_id = ? GROUP BY s.id").all(user.id) }));
  route('GET', `${BASE}/analytics/events`, true, ({ user, query }) => ({ events: db.prepare(`SELECT e.id, e.type, e.at, e.bot, e.campaign_id, r.email FROM email_events e LEFT JOIN email_recipients r ON r.id = e.recipient_id WHERE e.user_id = ? ${query.get('type') ? 'AND e.type = ?' : ''} ORDER BY e.id DESC LIMIT 100`).all(...(query.get('type') ? [user.id, query.get('type')] : [user.id])) }));
  route('GET', `${BASE}/analytics/export`, true, ({ user, query }) => {
    const cid = Number(query.get('campaign_id'));
    if (cid) {
      const c = db.prepare('SELECT * FROM email_campaigns WHERE id = ? AND user_id = ?').get(cid, user.id);
      if (!c) throw new HttpError(404, 'Campaign not found.');
      const rows = db.prepare(`SELECT r.email, r.status, r.variant, r.bounce_type, r.bounce_reason, r.submitted_at, r.delivered_at,
        (SELECT COUNT(*) FROM email_events e WHERE e.recipient_id = r.id AND e.type='open' AND e.bot=0) opens, (SELECT COUNT(*) FROM email_events e WHERE e.recipient_id = r.id AND e.type='click' AND e.bot=0) clicks FROM email_recipients r WHERE r.campaign_id = ? ORDER BY r.id`).all(cid);
      return { download: { name: `campaign-${cid}.csv`, type: 'text/csv; charset=utf-8', data: csv([['email', 'status', 'version', 'opens', 'clicks', 'bounce_type', 'bounce_reason', 'submitted_at', 'delivered_at'], ...rows.map((r) => [r.email, r.status, r.variant, r.opens, r.clicks, r.bounce_type, r.bounce_reason, r.submitted_at && new Date(r.submitted_at).toISOString(), r.delivered_at && new Date(r.delivered_at).toISOString()])]) } };
    }
    const rows = db.prepare("SELECT id, name, status, started_at FROM email_campaigns WHERE user_id = ? AND started_at IS NOT NULL ORDER BY id").all(user.id).map((c) => ({ ...c, s: campaignStats(db, c.id) }));
    return { download: { name: 'campaigns.csv', type: 'text/csv; charset=utf-8', data: csv([['campaign', 'status', 'recipients', 'accepted', 'delivered', 'bounced', 'unique_opens', 'unique_clicks', 'unsubscribes', 'open_rate_pct', 'click_rate_pct', 'bounce_rate_pct'], ...rows.map((c) => [c.name, c.status, c.s.total, c.s.accepted, c.s.delivered, c.s.bounced, c.s.unique_opens, c.s.unique_clicks, c.s.unsubscribes, c.s.rates.open, c.s.rates.click, c.s.rates.bounce])]) } };
  });

  /* ---------- contacts: richer fields and tags ---------- */
  route('GET', `${BASE}/tags`, true, ({ user }) => ({ tags: [...new Set(db.prepare("SELECT tags FROM contacts WHERE user_id = ? AND tags <> ''").all(user.id).flatMap((r) => r.tags.split(',')).filter(Boolean))].sort() }));
  route('PUT', '/api/v1/contacts/(\\d+)', true, ({ user, params, body }) => {
    const c = db.prepare('SELECT * FROM contacts WHERE id = ? AND user_id = ?').get(Number(params[0]), user.id);
    if (!c) throw new HttpError(404, 'Contact not found.');
    const tags = body.tags !== undefined ? (Array.isArray(body.tags) ? body.tags : String(body.tags).split(',')).map((t) => String(t).trim().toLowerCase().replace(/[^\w -]/g, '')).filter(Boolean).slice(0, 20).join(',') : c.tags;
    const custom = body.custom !== undefined && body.custom && typeof body.custom === 'object' ? JSON.stringify(Object.fromEntries(Object.entries(body.custom).slice(0, 20).map(([k, v]) => [String(k).replace(/[^\w]/g, '_').slice(0, 40), String(v).slice(0, 200)]))) : c.custom;
    db.prepare('UPDATE contacts SET name = ?, company = ?, tags = ?, custom = ?, birthday = ?, anniversary = ? WHERE id = ?').run(String(body.name ?? c.name).trim().slice(0, 120), body.company !== undefined ? String(body.company).slice(0, 120) : c.company, tags, custom, body.birthday !== undefined ? String(body.birthday).slice(0, 10) : c.birthday, body.anniversary !== undefined ? String(body.anniversary).slice(0, 10) : c.anniversary, c.id);
    return { ok: true };
  });

  /* ---------- admin: platform limits, usage, shared templates ---------- */
  route('GET', '/api/v1/admin/email', 'admin', () => {
    const one = (sql) => db.prepare(sql).get().n;
    return {
      limits: emailLimits(db), defaults: EMAIL_LIMIT_DEFAULTS,
      stats: { users_with_servers: one('SELECT COUNT(DISTINCT user_id) n FROM smtp_servers'), servers: one('SELECT COUNT(*) n FROM smtp_servers'), campaigns: one('SELECT COUNT(*) n FROM email_campaigns'), sending: one("SELECT COUNT(*) n FROM email_campaigns WHERE status='sending'"),
        sent_30d: db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE submitted_at > ? AND status IN ('sent','delivered','bounced')").get(now() - 30 * 86400000).n, bounced_30d: db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE bounced_at > ?").get(now() - 30 * 86400000).n },
      servers_by_status: db.prepare('SELECT status, COUNT(*) n FROM smtp_servers GROUP BY status').all(),
      shared_templates: db.prepare('SELECT id, name, category FROM email_templates WHERE is_shared = 1 ORDER BY category').all(),
      audit: db.prepare('SELECT a.id, a.actor, a.action, a.resource, a.at FROM audit_logs a ORDER BY a.id DESC LIMIT 50').all(),
    };
  });
  route('GET', '/api/v1/admin/email/quotas', 'admin', () => ({ plans: db.prepare('SELECT id, name, custom FROM plans ORDER BY sort, id').all().map((p) => ({ ...p, quota: ctx.quota({ email: 'x', plan_id: p.id }) })) }));
  route('PUT', '/api/v1/admin/email/quotas', 'admin', ({ user, body }) => {
    const p = db.prepare('SELECT id FROM plans WHERE id = ?').get(Number(body.plan_id));
    if (!p) throw bad('Choose a plan.');
    const all = ctx.kvGet(db, 'plan_quotas') ?? {};
    const n = (v, d) => Math.min(100000000, Math.max(0, Math.round(Number(v)) || d));
    const cur = ctx.quota({ email: 'x', plan_id: p.id });
    all[p.id] = { email_monthly: n(body.email_monthly, cur.email_monthly), storage_mb: n(body.storage_mb, cur.storage_mb), verify_monthly: n(body.verify_monthly, cur.verify_monthly), contacts: n(body.contacts, cur.contacts), whatsapp_monthly: n(body.whatsapp_monthly, cur.whatsapp_monthly) };
    ctx.kvSet(db, 'plan_quotas', all); audit(user, 'admin.email_quota', 'plan', p.id, cur, all[p.id]); return { quota: all[p.id] };
  });
  route('PUT', '/api/v1/admin/email/limits', 'admin', ({ user, body }) => {
    const cur = emailLimits(db);
    const n = (k, lo, hi) => (body[k] === undefined ? cur[k] : Math.min(hi, Math.max(lo, Math.round(Number(body[k]) || cur[k]))));
    const types = Array.isArray(body.attachment_types) ? body.attachment_types.map((x) => String(x).toLowerCase()).filter((x) => EMAIL_LIMIT_DEFAULTS.attachment_types.includes(x)) : cur.attachment_types;
    const next = { max_smtp: n('max_smtp', 1, 100), max_campaigns: n('max_campaigns', 1, 1000000), max_attachment_mb: n('max_attachment_mb', 1, 25), max_total_attachment_mb: n('max_total_attachment_mb', 1, 40), max_image_mb: n('max_image_mb', 1, 10), max_verify_per_job: n('max_verify_per_job', 10, 100000), max_templates: n('max_templates', 1, 10000), attachment_types: types };
    kvSet(db, 'email_limits', next); audit(user, 'admin.email_limits', 'platform', '', cur, next); return { limits: next };
  });
  route('POST', '/api/v1/admin/email/templates', 'admin', ({ user, body }) => {
    const src = db.prepare('SELECT * FROM email_templates WHERE id = ? AND user_id = ?').get(Number(body.template_id), user.id);
    if (!src) throw bad('Choose one of your own templates to share.');
    const n = now();
    const r = db.prepare('INSERT INTO email_templates (user_id, name, description, category, subject, preview_text, blocks, html, text, is_shared, created_by, created_at, updated_at) VALUES (NULL,?,?,?,?,?,?,?,?,1,?,?,?)').run(src.name, src.description, TEMPLATE_CATEGORIES.includes(src.category) ? src.category : 'Newsletter', src.subject, src.preview_text, src.blocks, src.html, src.text, user.email, n, n);
    return { id: Number(r.lastInsertRowid) };
  });
  route('DELETE', '/api/v1/admin/email/templates/(\\d+)', 'admin', ({ params }) => { db.prepare('DELETE FROM email_templates WHERE id = ? AND is_shared = 1').run(Number(params[0])); return { ok: true }; });

  void kvGet; void notify; void normalizeEmail; void cleanDomain;
}
