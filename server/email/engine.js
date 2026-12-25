import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { localDate, localHour } from '../util.js';
import { classifyBounce } from '../smtp.js';
import { contactVars, renderVars, expandSpintax, sanitizeHtml, htmlToText, trackLinks, DEFAULT_FOOTER_HTML } from './text.js';

export const CFG_DEFAULTS = { min_gap: 3, max_gap: 8, per_hour: 0, per_day: 0, pause_after: 0, pause_minutes: 10, auto_resume: true, window: null };
export const cfgOf = (c) => { let o = {}; try { o = JSON.parse(c.cfg || '{}'); } catch { /* ignore */ } return { ...CFG_DEFAULTS, ...o }; };
const J = (s, d) => { try { return JSON.parse(s); } catch { return d; } };

export function notify(db, userId, type, message, link = null, now = Date.now()) {
  db.prepare('INSERT INTO email_notifications (user_id, type, message, link, created_at) VALUES (?,?,?,?,?)').run(userId, type, message, link, now);
}
export function suppress(db, userId, email, reason, source = '', now = Date.now()) {
  db.prepare('INSERT OR IGNORE INTO email_suppressions (user_id, email, reason, source, created_at) VALUES (?,?,?,?,?)').run(userId, String(email).toLowerCase(), reason, source, now);
}

/** Capacity per server: what is left today and this hour. Counted from what was actually submitted. */
export function serverUsage(db, s, now, tz = 'Africa/Lagos') {
  const day = localDate(now, tz);
  const today = db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE smtp_id = ? AND sent_day = ? AND status IN ('sent','delivered','bounced')").get(s.id, day).n;
  const hour = db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE smtp_id = ? AND submitted_at > ? AND status IN ('sent','delivered','bounced')").get(s.id, now - 3600000).n;
  const left = Math.max(0, Math.min(s.daily_limit - today, s.hourly_limit ? s.hourly_limit - hour : Infinity));
  return { today, hour, remaining_today: Math.max(0, s.daily_limit - today), remaining_now: left };
}

/** id 0 means Outreachly managed sending: every platform server (owned by user 0). */
export function usableServers(db, ids, now) {
  if (!ids.length) return [];
  const real = ids.filter(Boolean);
  const rows = [
    ...(real.length ? db.prepare(`SELECT * FROM smtp_servers WHERE id IN (${real.map(() => '?').join(',')})`).all(...real) : []),
    ...(ids.includes(0) ? db.prepare('SELECT * FROM smtp_servers WHERE user_id = 0').all() : []),
  ];
  return rows.filter((s) => s.status === 'active' && s.tested_ok && !(s.unavailable_until && s.unavailable_until > now));
}

/** Total compliant capacity for a campaign right now (PRD 6.8). */
export function capacity(db, ids, now, tz) {
  return usableServers(db, ids, now).reduce((n, s) => n + serverUsage(db, s, now, tz).remaining_today, 0);
}

function pickServer(db, c, cands, now, tz) {
  const usable = cands.filter((s) => serverUsage(db, s, now, tz).remaining_now > 0 && !(s.min_gap && s.last_used_at && now - s.last_used_at < s.min_gap * 1000));
  if (!usable.length) return null;
  const strat = c.strategy;
  if (strat === 'manual') return usable[0];
  if (strat === 'priority') return [...usable].sort((a, b) => a.priority - b.priority || a.id - b.id)[0];
  if (strat === 'weighted') {
    const used = (s) => db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE campaign_id = ? AND smtp_id = ? AND status IN ('sent','delivered','bounced')").get(c.id, s.id).n;
    return [...usable].sort((a, b) => used(a) / Math.max(1, a.weight) - used(b) / Math.max(1, b.weight) || a.id - b.id)[0];
  }
  return [...usable].sort((a, b) => (a.last_used_at ?? 0) - (b.last_used_at ?? 0) || a.id - b.id)[0];
}

/** Resolve who gets a campaign. Suppressed, opted-out, invalid and unconsented addresses are removed, and counted. */
export function resolveAudience(db, userId, aud = { type: 'all' }) {
  // Sample/demo contacts (source='sample') are fake people for trying the product out — they must
  // never receive a real send, so this exclusion is unconditional, not part of any audience filter.
  const where = ['c.user_id = ?', 'c.email IS NOT NULL', "(c.source IS NULL OR c.source <> 'sample')"];
  const args = [userId];
  const type = aud.type ?? 'all';
  if (type === 'group' && aud.group_id) { where.push('c.group_id = ?'); args.push(Number(aud.group_id)); }
  if (type === 'manual') { const ids = (aud.contact_ids ?? []).map(Number).filter(Boolean); where.push(`c.id IN (${ids.map(() => '?').join(',') || 'NULL'})`); args.push(...ids); }
  let filter = aud.filter;
  if (type === 'segment' && aud.segment_id) { const s = db.prepare('SELECT filter FROM segments WHERE id = ? AND user_id = ?').get(Number(aud.segment_id), userId); filter = s ? J(s.filter, {}) : { never: true }; }
  if (type === 'tags') filter = { tags: aud.tags ?? [] };
  if (filter) {
    if (filter.never) where.push('0');
    if (filter.group_id) { where.push('c.group_id = ?'); args.push(Number(filter.group_id)); }
    if (filter.email_status) { where.push('c.email_status = ?'); args.push(String(filter.email_status)); }
    if (filter.company) { where.push('c.company LIKE ?'); args.push(`%${String(filter.company).replace(/[%_]/g, '')}%`); }
    if (filter.search) { where.push('(c.name LIKE ? OR c.email LIKE ?)'); const q = `%${String(filter.search).replace(/[%_]/g, '')}%`; args.push(q, q); }
    for (const t of (filter.tags ?? []).map((x) => String(x).trim().toLowerCase()).filter(Boolean)) { where.push("(',' || c.tags || ',') LIKE ?"); args.push(`%,${t.replace(/[%_]/g, '')},%`); }
  }
  const all = db.prepare(`SELECT c.* FROM contacts c WHERE ${where.join(' AND ')} ORDER BY c.id`).all(...args);
  const excl = new Set((aud.exclude_ids ?? []).map(Number));
  const sup = new Set(db.prepare('SELECT email FROM email_suppressions WHERE user_id = ?').all(userId).map((r) => r.email));
  const out = { eligible: [], total: all.length, excluded: { suppressed: 0, unsubscribed: 0, no_consent: 0, invalid: 0, manual: 0 } };
  for (const c of all) {
    if (excl.has(c.id)) out.excluded.manual++;
    else if (sup.has(c.email)) out.excluded.suppressed++;
    else if (c.opted_out_at) out.excluded.unsubscribed++;
    else if (!c.opted_in) out.excluded.no_consent++;
    else if (['invalid'].includes(c.email_status)) out.excluded.invalid++;
    else out.eligible.push(c);
  }
  return out;
}

export function readAttachments(db, c) {
  const ids = J(c.attachments, []);
  if (!ids.length) return [];
  return db.prepare(`SELECT * FROM email_files WHERE user_id = ? AND kind = 'attachment' AND id IN (${ids.map(() => '?').join(',')})`).all(c.user_id, ...ids.map(Number))
    .map((f) => { try { return { name: f.name, type: f.type, data: readFileSync(f.path) }; } catch { return null; } }).filter(Boolean);
}

/** Build the final message for one recipient: spintax, variables, footer, tracking, headers. */
export function composeMessage(db, c, r, contact, { baseUrl, rng = Math.random, tracking = true }) {
  const unsub = `${baseUrl}/u/${contact.unsub_token}`;
  const vars = { ...contactVars(contact), unsubscribe_url: unsub };
  const subjectIn = r.variant === 'B' ? J(c.ab, {}).subject_b || c.subject : r.variant === 'A' ? J(c.ab, {}).subject_a || c.subject : r.subject_override || c.subject;
  const seed = (() => { let x = (r.id * 2654435761) >>> 0; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; }; })();
  const sub = expandSpintax(subjectIn, seed);
  const bodyHtml = expandSpintax(c.html || '', seed);
  const bodyText = expandSpintax(c.text || '', seed);
  let html = bodyHtml.text ? sanitizeHtml(bodyHtml.text) : '';
  if (html && !/\{\{\s*unsubscribe_url\s*\}\}/.test(html)) html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${DEFAULT_FOOTER_HTML}</body>`) : html + DEFAULT_FOOTER_HTML;
  const subject = renderVars(sub.text, vars).replace(/[\r\n]+/g, ' ').trim();
  let htmlOut = html ? renderVars(html, vars, { escape: true }) : '';
  let text = bodyText.text ? renderVars(bodyText.text, vars) : htmlToText(htmlOut);
  if (!/\/u\/[a-f0-9]{32}/.test(text)) text += `\n\nUnsubscribe: ${unsub}`;
  if (htmlOut && tracking) {
    if (c.track_clicks) htmlOut = trackLinks(htmlOut, (url) => {
      db.prepare('INSERT OR IGNORE INTO email_links (campaign_id, url) VALUES (?, ?)').run(c.id, url);
      return db.prepare('SELECT id FROM email_links WHERE campaign_id = ? AND url = ?').get(c.id, url).id;
    }, (lid) => `${baseUrl}/t/c/${r.token}/${lid}`);
    if (c.track_opens) {
      const px = `<img src="${baseUrl}/t/o/${r.token}.gif" width="1" height="1" alt="" style="display:none">`;
      htmlOut = /<\/body>/i.test(htmlOut) ? htmlOut.replace(/<\/body>/i, px + '</body>') : htmlOut + px;
    }
  }
  return { subject, html: htmlOut || undefined, text, unsub, variation: [bodyHtml.variation, bodyText.variation, sub.variation].filter(Boolean).join('/') };
}

export function startCampaign(db, c, now, { force = false } = {}) {
  if (!['draft', 'scheduled'].includes(c.status)) return { ok: false, error: 'This campaign has already started.' };
  const aud = resolveAudience(db, c.user_id, J(c.audience, { type: 'all' }));
  if (!aud.eligible.length) return { ok: false, error: 'No eligible recipients. Contacts must have agreed to receive email and must not be unsubscribed or suppressed.' };
  const ab = J(c.ab, {});
  const ins = db.prepare('INSERT OR IGNORE INTO email_recipients (campaign_id, user_id, contact_id, email, token, variant, status, created_at) VALUES (?,?,?,?,?,?,?,?)');
  db.exec('BEGIN');
  try {
    const n = aud.eligible.length;
    const testN = ab.enabled ? Math.min(n, Math.max(2, Math.ceil((n * (Number(ab.test_pct) || 20)) / 100))) : 0;
    aud.eligible.forEach((ct, i) => {
      let variant = null, status = 'queued';
      if (ab.enabled) { if (i < testN) variant = i % 2 === 0 ? 'A' : 'B'; else { variant = 'rest'; status = 'held'; } }
      ins.run(c.id, c.user_id, ct.id, ct.email, randomBytes(12).toString('hex'), variant, status, now);
    });
    db.prepare("UPDATE email_campaigns SET status='sending', started_at=?, pause_reason=NULL, ab_state=? WHERE id=?")
      .run(now, JSON.stringify(ab.enabled ? { test_size: testN, started: now, phase: 'testing' } : {}), c.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { ok: true, queued: aud.eligible.length, excluded: aud.excluded };
}

/** Rates use the underlying event definitions (PRD 16.4). Without delivery events, accepted-minus-bounced is the base. */
export function campaignStats(db, id) {
  const r = db.prepare(`SELECT COUNT(*) total,
    COALESCE(SUM(status IN ('sent','delivered','bounced')),0) submitted, COALESCE(SUM(status='queued'),0) queued, COALESCE(SUM(status='held'),0) held,
    COALESCE(SUM(status='failed'),0) failed, COALESCE(SUM(status='skipped'),0) skipped, COALESCE(SUM(status='bounced'),0) bounced,
    COALESCE(SUM(delivered_at IS NOT NULL),0) delivered FROM email_recipients WHERE campaign_id = ?`).get(id);
  const ev = (t) => db.prepare("SELECT COUNT(DISTINCT recipient_id) n FROM email_events WHERE campaign_id = ? AND type = ? AND bot = 0").get(id, t).n;
  const evAll = (t) => db.prepare("SELECT COUNT(*) n FROM email_events WHERE campaign_id = ? AND type = ? AND bot = 0").get(id, t).n;
  const accepted = r.submitted - r.bounced;
  const base = r.delivered > 0 ? r.delivered : accepted;
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
  const opens = ev('open'), clicks = ev('click'), unsub = ev('unsubscribe');
  return {
    ...r, accepted, opens, unique_opens: opens, total_opens: evAll('open'), clicks: evAll('click'), unique_clicks: clicks, unsubscribes: unsub, complaints: ev('complaint'),
    delivery_basis: r.delivered > 0 ? 'delivered' : 'accepted',
    rates: { delivery: pct(r.delivered, r.submitted), bounce: pct(r.bounced, r.submitted), open: pct(opens, base), click: pct(clicks, base), click_to_open: pct(clicks, opens), unsubscribe: pct(unsub, base) },
  };
}

/** Two-proportion z-test. Returns a winner only when the difference is reliable and each side has enough samples. */
export function abResult(a, b, minSample = 30, metric = 'opens') {
  const key = metric === 'clicks' ? 'clicks' : 'opens';
  const na = a.n, nb = b.n;
  if (na < minSample || nb < minSample) return { winner: null, reliable: false, reason: `Each version needs at least ${minSample} delivered emails for a reliable result.` };
  const pa = a[key] / na, pb = b[key] / nb, p = (a[key] + b[key]) / (na + nb);
  const se = Math.sqrt(p * (1 - p) * (1 / na + 1 / nb));
  const z = se ? (pa - pb) / se : 0;
  if (Math.abs(z) < 1.96) return { winner: null, reliable: false, reason: 'The difference is too small to be reliable.', z };
  return { winner: z > 0 ? 'A' : 'B', reliable: true, z };
}

function abCounts(db, c) {
  const one = (v) => {
    const n = db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE campaign_id = ? AND variant = ? AND status IN ('sent','delivered')").get(c.id, v).n;
    const ev = (t) => db.prepare("SELECT COUNT(DISTINCT e.recipient_id) n FROM email_events e JOIN email_recipients r ON r.id = e.recipient_id WHERE e.campaign_id = ? AND r.variant = ? AND e.type = ? AND e.bot = 0").get(c.id, v, t).n;
    return { n, opens: ev('open'), clicks: ev('click') };
  };
  return { A: one('A'), B: one('B') };
}

/** Release the held audience once the test window has passed. */
function abStep(db, c, now) {
  const ab = J(c.ab, {}), st = J(c.ab_state, {});
  if (!ab.enabled || st.phase !== 'testing') return;
  const pending = db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE campaign_id = ? AND variant IN ('A','B') AND status IN ('queued','sending')").get(c.id).n;
  if (pending) return;
  const lastSent = db.prepare("SELECT MAX(submitted_at) m FROM email_recipients WHERE campaign_id = ? AND variant IN ('A','B')").get(c.id).m ?? now;
  if (now < lastSent + (Number(ab.duration_minutes) || 60) * 60000) return;
  const counts = abCounts(db, c);
  const res = abResult(counts.A, counts.B, Number(ab.min_sample) || 30, ab.metric);
  const done = (winner, note) => {
    db.prepare("UPDATE email_recipients SET variant = ?, status = 'queued' WHERE campaign_id = ? AND status = 'held'").run(winner, c.id);
    db.prepare("UPDATE email_campaigns SET ab_state = ?, pause_reason = NULL, status = 'sending' WHERE id = ?").run(JSON.stringify({ ...st, phase: 'done', winner, counts, note, decided_at: now }), c.id);
    notify(db, c.user_id, 'ab_complete', `A/B test finished for "${c.name}". Version ${winner} was sent to the rest. ${note}`, `#/email/campaign/${c.id}`, now);
  };
  if (res.winner) return done(res.winner, 'The result was reliable.');
  if (ab.auto === false) {
    db.prepare("UPDATE email_campaigns SET status='paused', pause_reason=?, ab_state=? WHERE id=?").run(`A/B test has no reliable winner. ${res.reason} Choose a version to send to the rest.`, JSON.stringify({ ...st, phase: 'awaiting', counts, note: res.reason }), c.id);
    notify(db, c.user_id, 'ab_complete', `A/B test for "${c.name}" needs your decision. ${res.reason}`, `#/email/campaign/${c.id}`, now);
  } else done('A', `No reliable winner (${res.reason}), so version A was used.`);
}

export function releaseAb(db, c, winner, now = Date.now()) {
  const st = J(c.ab_state, {});
  db.prepare("UPDATE email_recipients SET variant = ?, status = 'queued' WHERE campaign_id = ? AND status = 'held'").run(winner, c.id);
  db.prepare("UPDATE email_campaigns SET status='sending', pause_reason=NULL, ab_state=? WHERE id=?").run(JSON.stringify({ ...st, phase: 'done', winner, decided_at: now, note: 'Chosen by you.' }), c.id);
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const inWindow = (cfg, tz, now) => {
  const w = cfg.window; if (!w) return true;
  const h = localHour(now, tz);
  if (!(h >= (w.start ?? 0) && h < (w.end ?? 24))) return false;
  if (Array.isArray(w.days) && w.days.length) {
    const d = WEEKDAYS.indexOf(new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(new Date(now)));
    if (!w.days.includes(d)) return false;
  }
  return true;
};

/**
 * One scheduler pass. At most one message per sending campaign. Safe to call often.
 * `send(server, secret, mail)` is injected so tests use a fake transport.
 */
export async function emailTick(db, { now = Date.now(), rng = Math.random, send, vault, baseUrl = '' }) {
  // scheduled campaigns that are due
  for (const c of db.prepare("SELECT * FROM email_campaigns WHERE status = 'scheduled' AND scheduled_at <= ?").all(now)) {
    const r = startCampaign(db, c, now);
    if (!r.ok) { db.prepare("UPDATE email_campaigns SET status='failed', pause_reason=? WHERE id=?").run(r.error, c.id); notify(db, c.user_id, 'campaign_failed', `"${c.name}" could not start: ${r.error}`, `#/email/campaign/${c.id}`, now); }
    else notify(db, c.user_id, 'scheduled_start', `"${c.name}" started sending to ${r.queued} people.`, `#/email/campaign/${c.id}`, now);
  }
  // recover recipients stuck mid-send after a crash: never retry (could duplicate)
  db.prepare("UPDATE email_recipients SET status='failed', error='Interrupted while sending. Not retried to avoid a duplicate.' WHERE status='sending' AND next_attempt_at < ?").run(now - 600000);

  let sent = 0;
  for (const c of db.prepare("SELECT * FROM email_campaigns WHERE status = 'sending'").all()) {
    abStep(db, c, now);
    const fresh = db.prepare('SELECT * FROM email_campaigns WHERE id = ?').get(c.id);
    if (fresh.status !== 'sending') continue;
    const cfg = cfgOf(fresh);
    if (fresh.pause_until && now < fresh.pause_until) continue;
    if (fresh.next_send_at && now < fresh.next_send_at) continue;
    if (!inWindow(cfg, fresh.tz, now)) continue;
    const day = localDate(now, fresh.tz);
    if (cfg.per_day && db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE campaign_id = ? AND sent_day = ? AND status IN ('sent','delivered','bounced')").get(c.id, day).n >= cfg.per_day) continue;
    if (cfg.per_hour && db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE campaign_id = ? AND submitted_at > ? AND status IN ('sent','delivered','bounced')").get(c.id, now - 3600000).n >= cfg.per_hour) continue;

    // health guard
    const st = db.prepare("SELECT COALESCE(SUM(status='bounced'),0) b, COALESCE(SUM(status='failed'),0) f, COALESCE(SUM(status IN ('sent','delivered','bounced')),0) s FROM email_recipients WHERE campaign_id = ?").get(c.id);
    if (st.s >= 20 && (st.b / st.s) * 100 > 10) {
      db.prepare("UPDATE email_campaigns SET status='paused', pause_reason=? WHERE id=?").run(`Paused automatically: ${st.b} of ${st.s} emails bounced. Clean your list before resuming.`, c.id);
      notify(db, c.user_id, 'high_bounce', `"${c.name}" was paused because of a high bounce rate.`, `#/email/campaign/${c.id}`, now);
      continue;
    }

    const r = db.prepare("SELECT * FROM email_recipients WHERE campaign_id = ? AND status = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY id LIMIT 1").get(c.id, now);
    if (!r) {
      const open = db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE campaign_id = ? AND status IN ('queued','held','sending')").get(c.id).n;
      if (!open) {
        db.prepare("UPDATE email_campaigns SET status='completed', completed_at=? WHERE id=?").run(now, c.id);
        notify(db, c.user_id, 'campaign_complete', `"${c.name}" finished sending.`, `#/email/campaign/${c.id}`, now);
      }
      continue;
    }
    const contact = db.prepare('SELECT * FROM contacts WHERE id = ?').get(r.contact_id);
    const blocked = !contact || contact.opted_out_at || db.prepare('SELECT 1 x FROM email_suppressions WHERE user_id = ? AND email = ?').get(c.user_id, r.email);
    if (blocked) { db.prepare("UPDATE email_recipients SET status='skipped', error='Unsubscribed or suppressed' WHERE id=?").run(r.id); continue; }

    const ids = J(c.smtp_ids, []);
    const cands = usableServers(db, ids, now);
    if (!cands.length) {
      db.prepare("UPDATE email_campaigns SET status='paused', pause_reason='No working SMTP server is available. Check your servers, then resume.' WHERE id=?").run(c.id);
      notify(db, c.user_id, 'smtp_down', `"${c.name}" was paused: no working SMTP server.`, '#/email/smtp', now);
      continue;
    }
    // Managed sending has a per-customer daily ceiling so one account cannot use the shared servers up.
    const managedOnly = cands.every((s) => s.user_id === 0);
    const mcap = (db.prepare("SELECT v FROM kv WHERE k = 'managed_sending'").get() && JSON.parse(db.prepare("SELECT v FROM kv WHERE k = 'managed_sending'").get().v).daily_per_customer) || 1000;
    const mToday = db.prepare("SELECT COUNT(*) n FROM email_recipients r JOIN smtp_servers s ON s.id = r.smtp_id WHERE r.user_id = ? AND s.user_id = 0 AND r.sent_day = ? AND r.status IN ('sent','delivered','bounced')").get(c.user_id, day).n;
    const usableCands = mToday >= mcap ? cands.filter((s) => s.user_id !== 0) : cands;
    if (!usableCands.length && managedOnly) {
      db.prepare('UPDATE email_campaigns SET next_send_at=?, pause_reason=? WHERE id=?').run(now + 600000, `Daily limit of ${mcap} managed emails reached. Sending resumes tomorrow.`, c.id);
      continue;
    }
    const server = pickServer(db, c, usableCands, now, c.tz);
    if (!server) {
      const all = cands.every((s) => serverUsage(db, s, now, c.tz).remaining_today <= 0);
      db.prepare('UPDATE email_campaigns SET next_send_at=?, pause_reason=? WHERE id=?').run(now + (all ? 600000 : 15000), all ? 'Daily sending limit reached on every server. Sending resumes automatically when capacity returns.' : null, c.id);
      if (all) notify(db, c.user_id, 'limit_reached', `Daily sending limit reached for "${c.name}".`, '#/email/smtp', now);
      continue;
    }

    if (!db.prepare("UPDATE email_recipients SET status='sending', next_attempt_at=? WHERE id=? AND status='queued'").run(now, r.id).changes) continue;
    const msg = composeMessage(db, fresh, r, contact, { baseUrl, rng });
    const res = await send(server, vault.open(server.secret_enc), {
      to: r.email, subject: msg.subject, text: msg.text, html: msg.html, fromName: fresh.from_name || server.sender_name, from: server.user_id === 0 ? server.sender_email : fresh.from_email || server.sender_email,
      replyTo: fresh.reply_to || (server.user_id === 0 ? (db.prepare('SELECT email FROM users WHERE id = ?').get(c.user_id)?.email ?? undefined) : undefined), attachments: readAttachments(db, fresh),
      headers: { 'List-Unsubscribe': `<${msg.unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click', 'X-Outreachly-Campaign': String(c.id) },
    });
    if (res.ok) {
      db.prepare("UPDATE email_recipients SET status='sent', smtp_id=?, message_id=?, provider_id=?, subject_used=?, variation=?, submitted_at=?, sent_day=?, error=NULL, attempts=attempts+1 WHERE id=?")
        .run(server.id, res.messageId ?? null, res.id ?? null, msg.subject, msg.variation, now, day, r.id);
      db.prepare('UPDATE smtp_servers SET last_used_at=? WHERE id=?').run(now, server.id);
      sent++;
    } else {
      const cls = classifyBounce(res.code, res.error);
      if (res.status === 'auth_error') {
        db.prepare("UPDATE smtp_servers SET status='auth_error', last_error=? WHERE id=?").run(res.error, server.id);
        db.prepare("UPDATE email_recipients SET status='queued' WHERE id=?").run(r.id);
        notify(db, c.user_id, 'smtp_auth', `SMTP login failed for "${server.name}". Update the password.`, '#/email/smtp', now);
      } else if (['connection_failed', 'timeout', 'provider_unavailable', 'tls_error'].includes(res.status)) {
        db.prepare('UPDATE smtp_servers SET unavailable_until=?, last_error=? WHERE id=?').run(now + 300000, res.error, server.id);
        db.prepare("UPDATE email_recipients SET status='queued' WHERE id=?").run(r.id);
        notify(db, c.user_id, 'smtp_down', `"${server.name}" is not reachable. Other servers will be used for 5 minutes.`, '#/email/smtp', now);
      } else if (cls.type === 'hard') {
        db.prepare("UPDATE email_recipients SET status='bounced', smtp_id=?, bounce_type='hard', bounce_reason=?, error=?, bounced_at=?, submitted_at=?, sent_day=?, attempts=attempts+1 WHERE id=?").run(server.id, cls.reason, res.error, now, now, day, r.id);
        db.prepare("INSERT INTO email_events (user_id, campaign_id, recipient_id, type, source, data, at) VALUES (?,?,?,?,?,?,?)").run(c.user_id, c.id, r.id, 'bounce', 'smtp', JSON.stringify({ type: 'hard', reason: cls.reason }), now);
        if (cls.reason === 'Invalid recipient' || cls.reason === 'Domain does not exist') suppress(db, c.user_id, r.email, 'hard_bounce', 'smtp', now);
      } else {
        const attempts = r.attempts + 1;
        if (attempts >= 3) db.prepare("UPDATE email_recipients SET status='failed', error=?, bounce_type='soft', bounce_reason=?, attempts=? WHERE id=?").run(res.error, cls.reason, attempts, r.id);
        else db.prepare("UPDATE email_recipients SET status='queued', error=?, attempts=?, next_attempt_at=? WHERE id=?").run(res.error, attempts, now + 300000 * 2 ** (attempts - 1), r.id);
      }
    }

    const batch = fresh.batch_count + 1;
    const gap = Math.round((cfg.min_gap + rng() * Math.max(0, cfg.max_gap - cfg.min_gap)) * 1000);
    if (cfg.pause_after > 0 && batch >= cfg.pause_after) {
      if (cfg.auto_resume === false) db.prepare("UPDATE email_campaigns SET status='paused', pause_reason=?, batch_count=0 WHERE id=?").run(`Paused after ${cfg.pause_after} emails, as you asked. Resume when ready.`, c.id);
      else db.prepare('UPDATE email_campaigns SET batch_count=0, next_send_at=?, pause_until=? WHERE id=?').run(now + gap, now + cfg.pause_minutes * 60000, c.id);
    } else db.prepare('UPDATE email_campaigns SET batch_count=?, next_send_at=? WHERE id=?').run(batch, now + gap, c.id);
  }
  return sent;
}
