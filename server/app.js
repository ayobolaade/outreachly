import { readFile } from 'node:fs/promises';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tx, getSettings } from './db.js';
import { CEILINGS, dailyCap } from './limits.js';
import { verifyFirebaseToken } from './firebase.js';
import { normalizeEmail, normalizePhone, parseCsv, signToken, verifyToken, localDate } from './util.js';
import { smtpSend } from './smtp.js';
import { makeVault, kvGet, kvSet } from './email/schema.js';
import { registerEmailCore } from './email/routes.js';
import { registerEmailExtra } from './email/routes-extra.js';
import { eligibleIds as sharedEligibleIds, queueMessages } from './campaigns.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
// Our host's CDN caches /app.js for hours regardless of what cache-control we send, so a deploy that
// changes app.js can sit invisible behind a stale edge copy until that cache naturally expires. index.html
// itself isn't cached, so we stamp its <script src> with a hash of the *running* app.js's contents — a
// real code change here means a new process (restart), which means a new hash, which means a brand-new
// URL the CDN has never cached, so the new JS is guaranteed to load. Computed once per process; cheap.
let appJsVersion = null;
const getAppJsVersion = async () => {
  if (appJsVersion) return appJsVersion;
  try { appJsVersion = createHash('sha256').update(await readFile(path.join(PUBLIC_DIR, 'app.js'))).digest('hex').slice(0, 10); }
  catch { appJsVersion = String(Date.now()); }
  return appJsVersion;
};
const NGN_PER_USD = Number(process.env.NGN_PER_USD) || 1373; // approximate; set NGN_PER_USD to update
const WA_MARKETING_USD = 0.062; // Nigeria marketing rate seen Nov 2026. Check Meta's live rate card.
const OPT_OUT_WORDS = new Set(['STOP', 'UNSUBSCRIBE', 'OPT OUT', 'OPTOUT', 'CANCEL']);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);

export function createApp({ db, providers, now = () => Date.now(), env = process.env, secret = env.APP_SECRET || randomBytes(32).toString('hex'), verifyIdToken = (t) => verifyFirebaseToken(t, { projectId: env.FIREBASE_PROJECT_ID }), emailSend = null, resolver = null }) {
  const settingsFor = (uid) => getSettings(db, uid);

  const eligibleIds = (user, channel, groupId = null) =>
    sharedEligibleIds(db, { userId: user.id, channel, groupId, weeklyPerContact: settingsFor(user.id).weeklyPerContact, now: now() });

  const audience = (user, campaign) => {
    const n = eligibleIds(user, campaign.channel, campaign.group_id).length;
    const s = settingsFor(user.id);
    const cap = dailyCap(s, 0);
    return {
      eligible: n,
      daily_cap_today: cap,
      estimated_days: n ? Math.ceil(n / Math.max(1, s.steadyDaily)) : 0,
      estimated_cost_usd: campaign.channel === 'whatsapp' ? Math.round(n * WA_MARKETING_USD * 100) / 100 : 0,
      estimated_cost_ngn: campaign.channel === 'whatsapp' ? Math.round(n * WA_MARKETING_USD * NGN_PER_USD) : 0,
      cost_note: campaign.channel === 'whatsapp' ? 'Meta marketing-message estimate for Nigeria. Check the live rate card.' : null,
    };
  };

  const newToken = () => randomBytes(16).toString('hex');
  const ownCampaign = (user, id) => {
    const c = db.prepare('SELECT * FROM campaigns WHERE id = ? AND user_id = ?').get(Number(id), user.id);
    if (!c) throw new HttpError(404, 'Campaign not found.');
    return c;
  };
  const counts = (id) => db.prepare(`SELECT
      COALESCE(SUM(status='queued'),0) queued, COALESCE(SUM(status='sent'),0) sent,
      COALESCE(SUM(status='delivered'),0) delivered, COALESCE(SUM(status='read'),0) read_,
      COALESCE(SUM(status='failed'),0) failed, COALESCE(SUM(status='skipped'),0) skipped
      FROM messages WHERE campaign_id = ?`).get(id);

  const routes = [];
  const route = (method, pattern, auth, fn) => routes.push({ method, re: new RegExp(`^${pattern}$`), auth, fn });

  // ---- auth and roles
  // Role is read from the admin whitelist on every request, so removing an admin takes effect immediately.
  const isAdminEmail = (email) => !!db.prepare('SELECT 1 x FROM admin_emails WHERE email = ?').get(String(email).toLowerCase());
  // A customer who has connected and verified their own SMTP server costs Outreachly nothing to send
  // for them, so they get a discount off their plan price instead of being billed for managed sending.
  // This mirrors (and is configured alongside) the managed-sending settings in server/email/routes.js.
  const usesOwnSmtp = (userId) => !!db.prepare("SELECT 1 x FROM smtp_servers WHERE user_id = ? AND status = 'active' AND tested_ok = 1 LIMIT 1").get(userId);
  const pubUser = (u) => {
    const plan = u.plan_id ? db.prepare('SELECT * FROM plans WHERE id = ?').get(u.plan_id) : null;
    const discountPct = Number((kvGet(db, 'managed_sending') ?? {}).own_smtp_discount_pct ?? 10);     // the configured rate, shown whether or not it currently applies
    const applied = !!(plan && !plan.custom && usesOwnSmtp(u.id));
    const applyDiscount = (p) => (p == null ? null : applied ? Math.round(p * (1 - discountPct / 100)) : p);
    return {
      id: u.id, email: u.email, name: u.name, role: isAdminEmail(u.email) ? 'admin' : 'customer',
      plan: plan?.name ?? null, plan_expires_at: u.plan_expires_at ?? null, whatsapp_until: u.whatsapp_until ?? null, email_until: u.email_until ?? null,
      plan_price_ngn: plan?.custom ? null : plan?.price_ngn ?? null, plan_annual_price_ngn: plan?.custom ? null : plan?.annual_price_ngn ?? null,
      own_smtp_discount_pct: discountPct, own_smtp_discount_applied: applied,
      discounted_price_ngn: applyDiscount(plan?.price_ngn), discounted_annual_price_ngn: applyDiscount(plan?.annual_price_ngn),
      phone: u.phone ?? null, business_name: u.business_name ?? null,
      // Google only ever gives us a name and email. Ask once for the rest, right after first
      // sign-in, rather than never getting it at all.
      needs_profile: isAdminEmail(u.email) ? false : !(u.phone && u.business_name),
    };
  };
  const upsertUser = (email, name) => {
    let user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!user) {
      const r = db.prepare("INSERT INTO users (email, name, role, created_at) VALUES (?,?,'customer',?)").run(email, name || email.split('@')[0], now());
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(r.lastInsertRowid));
    }
    return user;
  };
  const session = (user) => ({ token: signToken({ uid: user.id, exp: now() + 7 * 86400000 }, secret), user: pubUser(user) });

  // Google sign-in only becomes the real thing once FIREBASE_CONFIG_JSON is set (the public web
  // app config from Firebase). Until then there's no way to prove an email belongs to the person
  // typing it, so admins are blocked from the typed-email dev-login below. Once Google is wired up,
  // that block kicks in automatically, and NODE_ENV=production hides dev-login entirely.
  // parseGoogleConfig never throws: a missing or malformed FIREBASE_CONFIG_JSON must not crash the
  // config route (which would otherwise look, from the browser, exactly like Google being unset at
  // all — the single most confusing failure mode here, so it gets a named, visible error instead).
  const parseGoogleConfig = () => {
    if (!env.FIREBASE_CONFIG_JSON) return { value: null, error: 'FIREBASE_CONFIG_JSON is not set in this environment. Add it under your host\'s Environment Variables and restart.' };
    try {
      const value = JSON.parse(env.FIREBASE_CONFIG_JSON);
      if (!value || typeof value !== 'object' || !value.apiKey || !value.appId) {
        return { value: null, error: 'FIREBASE_CONFIG_JSON is valid JSON but is missing "apiKey" or "appId" — check you pasted the whole config object.' };
      }
      return { value, error: null };
    } catch {
      return { value: null, error: 'FIREBASE_CONFIG_JSON is not valid JSON — check it was pasted as one unbroken line, with no characters changed (smart quotes from Word/Notes will break it).' };
    }
  };
  const googleConfigured = () => !!parseGoogleConfig().value;
  route('GET', '/api/v1/config', false, () => {
    const g = parseGoogleConfig();
    return {
      google: g.value,
      google_error: g.error,
      dev_login: env.NODE_ENV !== 'production' || !g.value,
    };
  });
  route('POST', '/api/v1/auth/google', false, async ({ body }) => {
    let id;
    try { id = await verifyIdToken(body.idToken); } catch (e) { throw new HttpError(401, e.message); }
    return session(upsertUser(id.email, id.name));
  });
  // One-time "finish setting up your account" step: phone and business name, which Google never
  // gives us. Shown right after first sign-in until both are filled in.
  route('PUT', '/api/v1/profile', true, ({ user, body }) => {
    const phone = String(body.phone ?? '').trim().slice(0, 30);
    const businessName = String(body.business_name ?? '').trim().slice(0, 120);
    if (!phone) throw bad('Enter a phone number.');
    if (!businessName) throw bad('Enter your business name.');
    db.prepare('UPDATE users SET phone = ?, business_name = ? WHERE id = ?').run(phone, businessName, user.id);
    return { ok: true };
  });
  // Typing an email proves nothing, so once Google sign-in is actually configured, whitelisted
  // admin emails can no longer use this route — see googleConfigured() above. Before that, it's
  // the only way in at all, so admins may use it too (bootstrapping a fresh deployment).
  route('POST', '/api/v1/auth/dev-login', false, ({ body }) => {
    if (env.NODE_ENV === 'production' && googleConfigured()) throw new HttpError(404, 'Not found.');
    const email = normalizeEmail(body.email);
    const name = String(body.name ?? '').trim().slice(0, 80);
    if (!email) throw bad('Enter a valid email address.');
    if (isAdminEmail(email) && googleConfigured()) throw new HttpError(403, 'Administrators sign in with Google.');
    return session(upsertUser(email, name));
  });
  route('GET', '/api/v1/auth/me', true, ({ user }) => ({ user: pubUser(user) }));

  // ---- admin console (administrators only)
  route('GET', '/api/v1/admin/overview', 'admin', () => {
    const one = (sql) => db.prepare(sql).get().n;
    const customers = db.prepare(`SELECT u.id, u.name, u.email, u.phone, u.business_name, u.created_at,
      (SELECT COUNT(*) FROM contacts c WHERE c.user_id = u.id) contacts,
      (SELECT COUNT(*) FROM campaigns c WHERE c.user_id = u.id) campaigns,
      (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id AND m.status IN ('sent','delivered','read')) sent
      FROM users u WHERE u.email NOT IN (SELECT email FROM admin_emails) ORDER BY u.id DESC LIMIT 500`).all();
    return {
      totals: { customers: customers.length, contacts: one('SELECT COUNT(*) n FROM contacts'), campaigns: one('SELECT COUNT(*) n FROM campaigns'),
        sent: one("SELECT COUNT(*) n FROM messages WHERE status IN ('sent','delivered','read')"), failed: one("SELECT COUNT(*) n FROM messages WHERE status='failed'") },
      customers, ceilings: CEILINGS,
    };
  });
  route('GET', '/api/v1/admin/admins', 'admin', () => ({ admins: db.prepare('SELECT email, added_by, created_at FROM admin_emails ORDER BY created_at, email').all() }));
  route('POST', '/api/v1/admin/admins', 'admin', ({ user, body }) => {
    const email = normalizeEmail(body.email);
    if (!email) throw bad('Enter a valid email address.');
    try { db.prepare('INSERT INTO admin_emails (email, added_by, created_at) VALUES (?,?,?)').run(email, user.email, now()); }
    catch (e) { if (String(e.message).includes('UNIQUE') || String(e.message).includes('PRIMARY')) throw new HttpError(409, 'That email is already an administrator.'); throw e; }
    return { ok: true };
  });
  route('PUT', '/api/v1/admin/admins/([^/]+)', 'admin', ({ params, body }) => {
    const from = normalizeEmail(decodeURIComponent(params[0]));
    const to = normalizeEmail(body.email);
    if (!to) throw bad('Enter a valid email address.');
    if (!from || !db.prepare('SELECT 1 x FROM admin_emails WHERE email = ?').get(from)) throw new HttpError(404, 'Administrator not found.');
    if (from !== to && db.prepare('SELECT 1 x FROM admin_emails WHERE email = ?').get(to)) throw new HttpError(409, 'That email is already an administrator.');
    db.prepare('UPDATE admin_emails SET email = ? WHERE email = ?').run(to, from);
    return { ok: true };
  });
  route('DELETE', '/api/v1/admin/admins/([^/]+)', 'admin', ({ params }) => {
    const email = normalizeEmail(decodeURIComponent(params[0]));
    if (db.prepare('SELECT COUNT(*) n FROM admin_emails').get().n <= 1) throw new HttpError(409, 'You cannot remove the last administrator.');
    const r = db.prepare('DELETE FROM admin_emails WHERE email = ?').run(email ?? '');
    if (!r.changes) throw new HttpError(404, 'Administrator not found.');
    return { ok: true };
  });

  // Onboard a customer directly: creates (or updates) their account and switches on their plan and
  // channel access immediately, no key to generate or redeem. They just sign in with that Google email.
  route('POST', '/api/v1/admin/customers', 'admin', ({ body }) => {
    const email = normalizeEmail(body.email);
    if (!email) throw bad("Enter the customer's email address.");
    if (db.prepare('SELECT 1 x FROM admin_emails WHERE email = ?').get(email)) throw bad('That email is already an administrator, not a customer.');
    const name = String(body.name ?? '').trim().slice(0, 120);
    const plan = body.plan_id ? db.prepare('SELECT id, name FROM plans WHERE id = ?').get(Number(body.plan_id)) : null;
    if (body.plan_id && !plan) throw bad('Choose one of your plans.');
    const days = Math.max(1, Math.min(3650, Number(body.days) || 30));
    const chans = (Array.isArray(body.channels) ? body.channels : ['whatsapp', 'email']).filter((c) => c === 'whatsapp' || c === 'email');
    if (!chans.length) throw bad('Give them access to at least one channel.');
    const t = now(), until = t + days * 86400000;
    const created = !db.prepare('SELECT 1 x FROM users WHERE email = ?').get(email);
    const result = tx(db, () => {
      if (created) db.prepare("INSERT INTO users (email, name, role, created_at) VALUES (?,?,'customer',?)").run(email, name || email.split('@')[0], t);
      const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      if (name) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, u.id);
      const wa = chans.includes('whatsapp') ? Math.max(until, u.whatsapp_until ?? 0) : u.whatsapp_until ?? null;
      const em = chans.includes('email') ? Math.max(until, u.email_until ?? 0) : u.email_until ?? null;
      db.prepare('UPDATE users SET plan_id = COALESCE(?, plan_id), plan_expires_at = ?, whatsapp_until = ?, email_until = ? WHERE id = ?')
        .run(plan?.id ?? null, Math.max(wa ?? 0, em ?? 0), wa, em, u.id);
      return { id: u.id };
    });
    return { id: result.id, email, created, plan: plan?.name ?? null, days, channels: chans };
  });

  // Lets an admin see the app exactly as one customer sees it, for support and QA, without knowing
  // or changing that customer's password (there isn't one — sign-in is Google-only). This issues a
  // normal, short-lived session token for the customer's own account; the admin's own session is
  // untouched and the browser switches back to it when they leave this view.
  route('POST', '/api/v1/admin/customers/(\\d+)/view-as', 'admin', ({ params }) => {
    const id = Number(params[0]);
    const cust = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!cust) throw new HttpError(404, 'Customer not found.');
    if (db.prepare('SELECT 1 x FROM admin_emails WHERE email = ?').get(cust.email)) throw new HttpError(409, 'That account is an administrator, not a customer.');
    return { token: signToken({ uid: cust.id, exp: now() + 3600000 }, secret), user: pubUser(cust) };
  });

  // Permanently delete a customer account: their own data only, never another admin's.
  route('DELETE', '/api/v1/admin/customers/(\\d+)', 'admin', ({ params }) => {
    const id = Number(params[0]);
    const cust = db.prepare('SELECT id, email FROM users WHERE id = ?').get(id);
    if (!cust) throw new HttpError(404, 'Customer not found.');
    if (db.prepare('SELECT 1 x FROM admin_emails WHERE email = ?').get(cust.email)) throw new HttpError(409, 'That account is an administrator, not a customer.');
    tx(db, () => {
      db.prepare('DELETE FROM email_links WHERE campaign_id IN (SELECT id FROM email_campaigns WHERE user_id = ?)').run(id);
      const perUser = [
        'messages', 'contacts', 'campaigns', 'groups', 'auto_replies', 'api_sends', 'api_keys', 'user_settings',
        'smtp_servers', 'email_templates', 'email_campaigns', 'email_recipients', 'email_events', 'email_suppressions',
        'segments', 'verify_jobs', 'domain_checks', 'email_notifications', 'email_settings', 'email_files', 'audit_logs',
      ];
      for (const t of perUser) db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(id);
      db.prepare('UPDATE license_keys SET redeemed_by = NULL WHERE redeemed_by = ?').run(id);
      db.prepare('DELETE FROM users WHERE id = ?').run(id);
    });
    return { ok: true };
  });

  // ---- plans: public list, admin management
  const planRow = (r) => ({ id: r.id, name: r.name, blurb: r.blurb, price_ngn: r.price_ngn, annual_price_ngn: r.annual_price_ngn, custom: !!r.custom, features: JSON.parse(r.features), popular: !!r.popular, active: !!r.active, sort: r.sort });
  const readPlan = (body) => {
    const name = String(body.name ?? '').trim().slice(0, 40);
    const price = Number(body.price_ngn);
    const features = (Array.isArray(body.features) ? body.features : String(body.features ?? '').split('\n')).map((f) => String(f).trim().slice(0, 120)).filter(Boolean).slice(0, 12);
    if (!name) throw bad('Give the plan a name.');
    if (!Number.isInteger(price) || price < 0 || price > 100_000_000) throw bad('Enter the price in whole naira.');
    const annual = body.annual_price_ngn === '' || body.annual_price_ngn == null ? null : Number(body.annual_price_ngn);
    if (annual !== null && (!Number.isInteger(annual) || annual < 0 || annual > 1_000_000_000)) throw bad('Enter the annual price in whole naira.');
    return { name, blurb: String(body.blurb ?? '').trim().slice(0, 120), price, annual, custom: body.custom ? 1 : 0, features: JSON.stringify(features), popular: body.popular ? 1 : 0, active: body.active === false ? 0 : 1, sort: Math.max(0, Math.min(99, Number(body.sort) || 0)) };
  };
  route('GET', '/api/v1/plans', false, () => ({ plans: db.prepare('SELECT * FROM plans WHERE active = 1 ORDER BY sort, id').all().map(planRow) }));
  route('GET', '/api/v1/admin/plans', 'admin', () => ({ plans: db.prepare('SELECT * FROM plans ORDER BY sort, id').all().map(planRow) }));
  route('POST', '/api/v1/admin/plans', 'admin', ({ user, body }) => {
    const p = readPlan(body);
    const r = db.prepare('INSERT INTO plans (name, blurb, price_ngn, annual_price_ngn, custom, features, popular, active, sort, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(p.name, p.blurb, p.price, p.annual, p.custom, p.features, p.popular, p.active, p.sort, user.email, now());
    return { id: Number(r.lastInsertRowid) };
  });
  route('PUT', '/api/v1/admin/plans/(\\d+)', 'admin', ({ user, params, body }) => {
    const p = readPlan(body);
    const r = db.prepare('UPDATE plans SET name=?, blurb=?, price_ngn=?, annual_price_ngn=?, custom=?, features=?, popular=?, active=?, sort=?, updated_by=?, updated_at=? WHERE id=?').run(p.name, p.blurb, p.price, p.annual, p.custom, p.features, p.popular, p.active, p.sort, user.email, now(), Number(params[0]));
    if (!r.changes) throw new HttpError(404, 'Plan not found.');
    return { ok: true };
  });
  route('DELETE', '/api/v1/admin/plans/(\\d+)', 'admin', ({ params }) => {
    const r = db.prepare('DELETE FROM plans WHERE id = ?').run(Number(params[0]));
    if (!r.changes) throw new HttpError(404, 'Plan not found.');
    return { ok: true };
  });

  // ---- billing: a customer subscribing and paying for their own plan, card today, airtime later.
  // Card payments never touch a card number here — Paystack hosts that page, we only get a reference.
  const paystackRef = () => 'ork_' + randomBytes(12).toString('hex');
  const priceFor = (plan, period, user) => {
    const base = period === 'year' ? plan.annual_price_ngn : plan.price_ngn;
    if (base == null) return null;
    const discountPct = Number((kvGet(db, 'managed_sending') ?? {}).own_smtp_discount_pct ?? 10);
    return usesOwnSmtp(user.id) ? Math.round(base * (1 - discountPct / 100)) : base;
  };
  route('GET', '/api/v1/billing/plans', true, ({ user }) => ({
    plans: db.prepare('SELECT * FROM plans WHERE active = 1 AND custom = 0 ORDER BY sort, id').all().map((r) => {
      const p = planRow(r);
      return { ...p, checkout_price_ngn: priceFor(r, 'month', user), checkout_annual_price_ngn: priceFor(r, 'year', user) };
    }),
    card_available: !!providers.paystack,
  }));
  route('POST', '/api/v1/billing/checkout', true, async ({ user, body }) => {
    if (body.method === 'airtime') throw new HttpError(409, 'Paying with airtime is coming soon. Use a card for now.');
    if (!providers.paystack) throw new HttpError(503, "Card payments aren't set up yet. An administrator needs to add a Paystack secret key.");
    const plan = db.prepare('SELECT * FROM plans WHERE id = ? AND active = 1 AND custom = 0').get(Number(body.plan_id));
    if (!plan) throw bad('Choose one of the available plans.');
    const period = body.period === 'year' ? 'year' : 'month';
    const price = priceFor(plan, period, user);
    if (price == null) throw bad(`That plan has no ${period}ly price.`);
    const reference = paystackRef();
    db.prepare('INSERT INTO payments (reference, user_id, plan_id, period, amount_ngn, method, status, created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(reference, user.id, plan.id, period, price, 'card', 'pending', now());
    const r = await providers.paystack.initialize({
      email: user.email, amountKobo: price * 100, reference,
      callbackUrl: `${env.BASE_URL || ''}/#/settings?billing=${reference}`,
      metadata: { user_id: user.id, plan_id: plan.id, period },
    });
    if (!r.ok) throw new HttpError(502, 'Could not start the payment: ' + r.error);
    return { authorization_url: r.authorizationUrl, reference };
  });
  route('POST', '/api/v1/billing/verify', true, async ({ user, body }) => {
    if (!providers.paystack) throw new HttpError(503, "Card payments aren't set up yet.");
    const reference = String(body.reference ?? '');
    const pay = db.prepare('SELECT * FROM payments WHERE reference = ? AND user_id = ?').get(reference, user.id);
    if (!pay) throw new HttpError(404, 'Payment not found.');
    if (pay.status === 'paid') return { ok: true, already: true };
    const r = await providers.paystack.verify(reference);
    if (!r.ok) throw new HttpError(502, 'Could not confirm the payment: ' + r.error);
    if (r.status !== 'success') {
      db.prepare('UPDATE payments SET status = ? WHERE reference = ?').run(r.status === 'abandoned' ? 'abandoned' : 'failed', reference);
      return { ok: false, status: r.status };
    }
    if (r.amountKobo !== pay.amount_ngn * 100) throw new HttpError(409, "The amount Paystack confirmed doesn't match what this payment was for.");
    const days = pay.period === 'year' ? 365 : 30;
    const t = now(), until = t + days * 86400000;
    tx(db, () => {
      db.prepare("UPDATE payments SET status = 'paid', paid_at = ? WHERE reference = ?").run(t, reference);
      const u = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
      const wa = Math.max(until, u.whatsapp_until ?? 0), em = Math.max(until, u.email_until ?? 0);
      db.prepare('UPDATE users SET plan_id = ?, plan_expires_at = ?, whatsapp_until = ?, email_until = ? WHERE id = ?').run(pay.plan_id, Math.max(wa, em), wa, em, user.id);
    });
    return { ok: true };
  });

  // ---- contacts: two separate address books, never one shared record. A row's "channel" says which
  // book it's in, and it only ever carries the one field (phone or email) that channel uses — the other
  // is always null, even if a caller supplies it. Importing the same person for both channels makes two
  // rows, not one updated row; that's the point, not a bug.
  const CHANNELS = ['whatsapp', 'email'];
  const readChannel = (v) => (CHANNELS.includes(v) ? v : (() => { throw bad('Choose whatsapp or email.'); })());
  route('GET', '/api/v1/contacts', true, ({ user, query }) => ({
    contacts: db.prepare('SELECT id, name, phone, email, opted_in, consent_source, opted_out_at, created_at, group_id, wa_blocked FROM contacts WHERE user_id = ? AND channel = ? ORDER BY id DESC LIMIT 1000').all(user.id, readChannel(query.get('channel'))),
  }));
  const insertContact = (user, { channel, name, phone, email, optedIn, source, groupId = null }) => {
    readChannel(channel);
    const p = channel === 'whatsapp' && phone ? normalizePhone(phone) : null;
    const e = channel === 'email' && email ? normalizeEmail(email) : null;
    if (channel === 'whatsapp' && phone && !p) throw bad('That phone number is not valid. Include the country code, for example +234 803 123 4567.');
    if (channel === 'email' && email && !e) throw bad('That email address is not valid.');
    if (!p && !e) throw bad(channel === 'whatsapp' ? 'Add a phone number.' : 'Add an email address.');
    const cap = quota(user).contacts;
    const have = db.prepare('SELECT COUNT(*) n FROM contacts WHERE user_id = ?').get(user.id).n;
    if (have >= cap) throw new HttpError(402, `You have reached your plan's ${cap.toLocaleString('en-NG')} contacts. Upgrade your plan to add more.`);
    const t = now();
    try {
      const r = db.prepare('INSERT INTO contacts (user_id, name, phone, email, channel, opted_in, consent_source, consent_at, unsub_token, created_at, group_id, source) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(user.id, String(name ?? '').trim().slice(0, 120), p, e, channel, optedIn ? 1 : 0, optedIn ? source : null, optedIn ? t : null, newToken(), t, groupId, source);
      return Number(r.lastInsertRowid);
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) throw new HttpError(409, `A ${channel === 'whatsapp' ? 'WhatsApp contact with that number' : 'contact with that email address'} already exists.`);
      throw err;
    }
  };
  route('POST', '/api/v1/contacts', true, ({ user, body }) => ({ id: insertContact(user, { ...body, optedIn: body.opted_in === true, source: 'manual' }) }));
  route('PUT', '/api/v1/contacts/(\\d+)/block', true, ({ user, params, body }) => {
    const r = db.prepare("UPDATE contacts SET wa_blocked = ? WHERE id = ? AND user_id = ? AND channel = 'whatsapp'").run(body.blocked ? 1 : 0, Number(params[0]), user.id);
    if (!r.changes) throw new HttpError(404, 'Contact not found.');
    return { ok: true };
  });
  // A standing WhatsApp block list, like WaSender's: numbers you never want a WhatsApp send to reach, regardless of consent on file.
  route('POST', '/api/v1/contacts/block-list', true, ({ user, body }) => {
    const nums = String(body.numbers ?? '').split(/[\s,;]+/).map((n) => normalizePhone(n)).filter(Boolean);
    if (!nums.length) throw bad('Enter at least one WhatsApp number.');
    let blocked = 0;
    const upd = db.prepare("UPDATE contacts SET wa_blocked = 1 WHERE user_id = ? AND phone = ? AND channel = 'whatsapp'");
    for (const n of nums) { if (upd.run(user.id, n).changes) blocked++; }
    return { blocked, total: nums.length };
  });
  route('DELETE', '/api/v1/contacts/(\\d+)', true, ({ user, params }) => {
    const r = tx(db, () => {
      db.prepare("DELETE FROM messages WHERE contact_id = ? AND user_id = ? AND status = 'queued'").run(Number(params[0]), user.id);
      return db.prepare('DELETE FROM contacts WHERE id = ? AND user_id = ?').run(Number(params[0]), user.id);
    });
    if (!r.changes) throw new HttpError(404, 'Contact not found.');
    return { ok: true };
  });
  route('POST', '/api/v1/contacts/import', true, ({ user, body }) => {
    const channel = readChannel(body.channel);
    if (body.consent !== true) throw bad('Confirm that everyone in this file agreed to receive your messages.');
    const rows = parseCsv(String(body.csv ?? '').slice(0, 2_000_000));
    if (!rows.length) throw bad('The file is empty.');
    const head = rows[0].map((h) => h.trim().toLowerCase());
    const hasHeader = head.some((h) => ['name', 'phone', 'email'].includes(h));
    const idx = (k, dflt) => (hasHeader ? head.indexOf(k) : dflt);
    const [iN, iV] = [idx('name', 0), idx(channel === 'whatsapp' ? 'phone' : 'email', 1)];
    const known = ['name', 'phone', 'email', 'company', 'tags', 'birthday', 'anniversary'];
    const iExtra = Object.fromEntries(['company', 'tags', 'birthday', 'anniversary'].map((k) => [k, hasHeader ? head.indexOf(k) : -1]));
    const iCustom = hasHeader ? head.map((h, i) => [h, i]).filter(([h]) => h && !known.includes(h)) : [];
    const groupId = body.group_id ? Number(body.group_id) : null;
    if (groupId && !db.prepare('SELECT 1 FROM groups WHERE id = ? AND user_id = ?').get(groupId, user.id)) throw bad('Choose one of your groups.');
    let added = 0, duplicates = 0, invalid = 0, overLimit = 0;
    const errors = [];
    tx(db, () => {
      let line = hasHeader ? 1 : 0;
      for (const row of hasHeader ? rows.slice(1) : rows) {
        line++;
        if (overLimit) { overLimit++; continue; }
        try {
          // Only the field this channel's book uses is ever read from the row, even if the file has
          // both columns (e.g. a combined export) — the other channel's field never leaks across.
          const id = insertContact(user, { channel, name: row[iN], phone: channel === 'whatsapp' ? row[iV]?.trim() || null : null, email: channel === 'email' ? row[iV]?.trim() || null : null, optedIn: true, source: 'import', groupId });
          const custom = Object.fromEntries(iCustom.map(([h, i]) => [h.replace(/[^\w]/g, '_').slice(0, 40), String(row[i] ?? '').trim().slice(0, 200)]).filter(([, v]) => v));
          const get = (k) => (iExtra[k] >= 0 ? String(row[iExtra[k]] ?? '').trim() : '');
          const tags = get('tags').split(/[;,|]/).map((t) => t.trim().toLowerCase().replace(/[^\w -]/g, '')).filter(Boolean).slice(0, 20).join(',');
          db.prepare('UPDATE contacts SET company = ?, tags = ?, birthday = ?, anniversary = ?, custom = ? WHERE id = ?').run(get('company').slice(0, 120) || null, tags, get('birthday').slice(0, 10) || null, get('anniversary').slice(0, 10) || null, Object.keys(custom).length ? JSON.stringify(custom) : null, id);
          added++;
        } catch (e) {
          if (e.status === 409) { duplicates++; if (errors.length < 50) errors.push({ line, reason: 'Already exists' }); }
          else if (e.status === 400) { invalid++; if (errors.length < 50) errors.push({ line, reason: e.message }); }
          else if (e.status === 402) { overLimit = 1; }
          else throw e;
        }
      }
    });
    return { added, duplicates, invalid, overLimit, errors };
  });

  // ---- sample data: a few obviously-fake contacts an admin can drop into their own account to see
  // the product filled in, and clear out again later. Marked source='sample' and never real people —
  // the email addresses use example.com (reserved by IANA so it can never deliver to a real inbox) and
  // campaigns.js / email/engine.js both refuse to send to source='sample' contacts no matter what, so
  // a demo broadcast can never reach a real phone number or inbox even by accident.
  const SAMPLE_WHATSAPP = [
    { name: 'Adebayo Ogundimu', phone: '+234 800 100 0001' },
    { name: 'Folasade Adeyemi', phone: '+234 800 100 0002' },
    { name: 'Kehinde Oyelaran', phone: '+234 800 100 0003' },
    { name: 'Taiwo Bello', phone: '+234 800 100 0004' },
    { name: 'Yetunde Afolabi', phone: '+234 800 100 0005' },
    { name: 'Babatunde Okunola', phone: '+234 800 100 0006' },
  ];
  const SAMPLE_EMAIL = [
    { name: 'Adeola Fashola', email: 'adeola.fashola@example.com' },
    { name: 'Bisi Adewale', email: 'bisi.adewale@example.com' },
    { name: 'Temidayo Ajayi', email: 'temidayo.ajayi@example.com' },
    { name: 'Olamide Fagbenle', email: 'olamide.fagbenle@example.com' },
    { name: 'Ifeoluwa Odunsi', email: 'ifeoluwa.odunsi@example.com' },
    { name: 'Omotola Akingbade', email: 'omotola.akingbade@example.com' },
  ];
  route('POST', '/api/v1/admin/sample-data', 'admin', ({ user }) => {
    let added = 0;
    for (const s of SAMPLE_WHATSAPP) {
      try { insertContact(user, { channel: 'whatsapp', name: s.name, phone: s.phone, email: null, optedIn: true, source: 'sample' }); added++; } catch (e) { if (e.status !== 409) throw e; }
    }
    for (const s of SAMPLE_EMAIL) {
      try { insertContact(user, { channel: 'email', name: s.name, phone: null, email: s.email, optedIn: true, source: 'sample' }); added++; } catch (e) { if (e.status !== 409) throw e; }
    }
    return { added };
  });
  route('DELETE', '/api/v1/admin/sample-data', 'admin', ({ user }) => {
    const r = db.prepare("DELETE FROM contacts WHERE user_id = ? AND source = 'sample'").run(user.id);
    return { removed: r.changes };
  });

  // ---- access keys: generated by admins, emailed to the customer, redeemed after sign-in
  const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const makeCode = () => 'OUT-' + [0, 1, 2].map(() => Array.from(randomBytes(4), (b) => KEY_ALPHABET[b % KEY_ALPHABET.length]).join('')).join('-');
  const hashCode = (c) => createHash('sha256').update(c.toUpperCase().replace(/\s/g, '')).digest('hex');
  const CHANNEL_NAMES = { whatsapp: 'WhatsApp', email: 'Email' };
  const keyEmail = (code, plan, days, channels) => ({
    subject: 'Your Outreachly access key',
    body: `Hello,\n\nYour Outreachly access key is:\n\n${code}\n\nIt gives you ${channels.map((c) => CHANNEL_NAMES[c]).join(' and ')} access on the ${plan} plan for ${days} days.\n\nTo use it: sign in at ${env.BASE_URL || ''}/#/signin, open Settings and enter the key under Redeem an access key.\n\nKeep this key private. It can be used once.\n\nOutreachly`,
  });
  const issueKey = async (admin, { email, planId, days, send, channels }) => {
    const plan = planId ? db.prepare('SELECT id, name FROM plans WHERE id = ?').get(planId) : null;
    if (planId && !plan) throw bad('Choose one of your plans.');
    const code = makeCode();
    const r = db.prepare('INSERT INTO license_keys (code_hash, hint, plan_id, days, email, channels, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(hashCode(code), code.slice(-4), plan?.id ?? null, days, email, channels.join(','), admin.email, now());
    const id = Number(r.lastInsertRowid);
    let emailed = false, error = null;
    if (email && send) {
      const m = keyEmail(code, plan?.name ?? 'Outreachly', days, channels);
      const s = await providers.email.send({ to: email, subject: m.subject, body: m.body });
      emailed = !!s.ok; error = s.ok ? null : String(s.error ?? 'Email failed').slice(0, 200);
      db.prepare('UPDATE license_keys SET emailed_at = ?, email_error = ? WHERE id = ?').run(s.ok ? now() : null, error, id);
    }
    return { id, code, email, emailed, error };
  };
  const readKeyInput = (body) => {
    const days = Number(body.days);
    if (!Number.isInteger(days) || days < 1 || days > 3650) throw bad('Enter the number of days, from 1 to 3650.');
    const channels = ['whatsapp', 'email'].filter((c) => (Array.isArray(body.channels) ? body.channels : ['whatsapp', 'email']).includes(c));
    if (!channels.length) throw bad('Choose WhatsApp, email or both.');
    return { days, planId: body.plan_id ? Number(body.plan_id) : null, send: body.send !== false, channels };
  };
  route('GET', '/api/v1/admin/keys', 'admin', () => ({ keys: db.prepare(`SELECT k.id, k.hint, k.email, k.days, k.channels, k.status, k.source, k.created_at, k.emailed_at, k.email_error, k.redeemed_at, p.name plan
    FROM license_keys k LEFT JOIN plans p ON p.id = k.plan_id ORDER BY k.id DESC LIMIT 300`).all() }));
  route('POST', '/api/v1/admin/keys', 'admin', async ({ user, body }) => {
    const { days, planId, send, channels } = readKeyInput(body);
    const emails = [...new Set((Array.isArray(body.emails) ? body.emails : String(body.emails ?? '').split(/[\s,;]+/)).map((e) => normalizeEmail(e)).filter(Boolean))];
    if (emails.length > 200) throw bad('Send up to 200 keys at a time.');
    if (emails.length) {
      const out = [];
      for (const email of emails) out.push(await issueKey(user, { email, planId, days, send, channels }));
      return { issued: out.map((k) => ({ email: k.email, code: k.code, emailed: k.emailed, error: k.error })) };
    }
    const count = Math.min(50, Math.max(1, Number(body.count) || 1));
    const out = [];
    for (let i = 0; i < count; i++) out.push(await issueKey(user, { email: null, planId, days, send: false, channels }));
    return { issued: out.map((k) => ({ email: null, code: k.code, emailed: false, error: null })) };
  });
  route('DELETE', '/api/v1/admin/keys/(\\d+)', 'admin', ({ params }) => {
    const r = db.prepare("UPDATE license_keys SET status = 'revoked' WHERE id = ? AND status = 'unused'").run(Number(params[0]));
    if (!r.changes) throw new HttpError(409, 'Only unused keys can be revoked.');
    return { ok: true };
  });
  // Keys made with your own key-generator tool (e.g. a reseller keygen): paste or upload codes, Outreachly just stores and hands them out.
  route('POST', '/api/v1/admin/keys/import', 'admin', ({ user, body }) => {
    const { days, planId, channels } = readKeyInput(body);
    const raw = Array.isArray(body.codes) ? body.codes : String(body.codes ?? '').split(/[\r\n,;]+/);
    const codes = [...new Set(raw.map((c) => String(c).trim()).filter(Boolean))];
    if (!codes.length) throw bad('Paste or upload at least one key code.');
    if (codes.length > 1000) throw bad('Import up to 1000 keys at a time.');
    const emails = (Array.isArray(body.emails) ? body.emails : String(body.emails ?? '').split(/[\s,;]+/)).map((e) => normalizeEmail(e)).filter(Boolean);
    const ins = db.prepare('INSERT OR IGNORE INTO license_keys (code_hash, hint, plan_id, days, email, channels, created_by, created_at, source) VALUES (?,?,?,?,?,?,?,?,?)');
    const plan = planId ? db.prepare('SELECT id FROM plans WHERE id = ?').get(planId) : null;
    if (planId && !plan) throw bad('Choose one of your plans.');
    let added = 0, duplicates = 0;
    codes.forEach((code, i) => {
      const r = ins.run(hashCode(code), code.slice(-4), plan?.id ?? null, days, emails[i] ?? null, channels.join(','), user.email, now(), 'imported');
      if (r.changes) added++; else duplicates++;
    });
    return { added, duplicates, total: codes.length };
  });
  route('POST', '/api/v1/keys/redeem', true, ({ user, body }) => {
    const code = String(body.code ?? '').trim();
    if (!code) throw bad('Enter your access key.');
    const k = db.prepare('SELECT * FROM license_keys WHERE code_hash = ?').get(hashCode(code));
    if (!k || k.status !== 'unused') throw new HttpError(404, 'That key is not valid or has already been used.');
    if (k.email && k.email !== user.email) throw new HttpError(403, 'That key was issued to a different email address.');
    const chans = k.channels.split(',').filter((c) => c === 'whatsapp' || c === 'email');
    const until = (c) => Math.max(now(), user[c + '_until'] ?? 0) + k.days * 86400000;   // column names come from the allowlist above
    const wa = chans.includes('whatsapp') ? until('whatsapp') : user.whatsapp_until ?? null;
    const em = chans.includes('email') ? until('email') : user.email_until ?? null;
    const expires = Math.max(wa ?? 0, em ?? 0);
    tx(db, () => {
      db.prepare('UPDATE users SET whatsapp_until = ?, email_until = ? WHERE id = ?').run(wa, em, user.id);
      db.prepare("UPDATE license_keys SET status = 'redeemed', redeemed_by = ?, redeemed_at = ? WHERE id = ?").run(user.id, now(), k.id);
      db.prepare('UPDATE users SET plan_id = COALESCE(?, plan_id), plan_expires_at = ? WHERE id = ?').run(k.plan_id, expires, user.id);
    });
    return { user: pubUser(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)) };
  });

  // ---- developer API keys: admin-issued, scoped to one customer account, for outside systems
  // (a store, OneForm, or any other app) to call Outreachly's sending API directly.
  const API_SCOPES = ['email:send'];
  const makeApiKey = () => 'out_live_' + randomBytes(24).toString('hex');
  const hashApiKey = (k) => createHash('sha256').update(k).digest('hex');
  route('GET', '/api/v1/admin/api-keys', 'admin', () => ({
    keys: db.prepare(`SELECT k.id, k.label, k.hint, k.scopes, k.status, k.created_at, k.last_used_at, u.email customer_email, u.name customer_name
      FROM api_keys k JOIN users u ON u.id = k.user_id ORDER BY k.id DESC LIMIT 300`).all(),
  }));
  route('POST', '/api/v1/admin/api-keys', 'admin', ({ user, body }) => {
    const label = String(body.label ?? '').trim().slice(0, 80) || 'API key';
    const email = normalizeEmail(body.email);
    if (!email) throw bad('Enter the customer email this key belongs to.');
    const customer = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!customer) throw bad('That email has no Outreachly account yet. The customer must sign in at least once first.');
    const scopes = (Array.isArray(body.scopes) ? body.scopes : API_SCOPES).filter((s) => API_SCOPES.includes(s));
    if (!scopes.length) throw bad('Choose at least one permission for this key.');
    const key = makeApiKey();
    const r = db.prepare('INSERT INTO api_keys (label, key_hash, hint, user_id, scopes, created_by, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(label, hashApiKey(key), key.slice(-4), customer.id, scopes.join(','), user.email, now());
    return { id: Number(r.lastInsertRowid), key, label, customer_email: customer.email, scopes };
  });
  route('DELETE', '/api/v1/admin/api-keys/(\\d+)', 'admin', ({ params }) => {
    const r = db.prepare("UPDATE api_keys SET status = 'revoked', revoked_at = ? WHERE id = ? AND status = 'active'").run(now(), Number(params[0]));
    if (!r.changes) throw new HttpError(409, 'That key is already revoked.');
    return { ok: true };
  });

  // ---- public API: what a connected API key is actually allowed to call.
  // Authenticated with an x-api-key header instead of a signed-in session, so an outside
  // system (an e-commerce store, OneForm, a Zapier-style automation) can call it directly.
  route('POST', '/api/v1/public/email/send', 'apikey', async ({ user, apiKey, body }) => {
    if (!apiKey.scopes.includes('email:send')) throw new HttpError(403, 'This API key does not have email-sending permission.');
    const to = (Array.isArray(body.to) ? body.to : [body.to]).map(normalizeEmail).filter(Boolean).slice(0, 50);
    if (!to.length) throw bad('Provide at least one valid "to" email address.');
    const subject = String(body.subject ?? '').trim().slice(0, 200);
    if (!subject) throw bad('Provide a "subject".');
    const html = body.html ? String(body.html).slice(0, 400000) : null;
    const text = String(body.text ?? '').trim().slice(0, 50000);
    if (!html && !text) throw bad('Provide "text" or "html" content.');
    const q = quota(user).email_monthly;
    const today = localDate(now(), 'Africa/Lagos');
    const monthStart = Date.parse(new Date(now()).toISOString().slice(0, 8) + '01T00:00:00Z');
    const used = db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE user_id = ? AND submitted_at >= ? AND status IN ('sent','delivered','bounced')").get(user.id, monthStart).n
      + db.prepare("SELECT COUNT(*) n FROM api_sends WHERE user_id = ? AND created_at >= ? AND status = 'sent'").get(user.id, monthStart).n;
    if (used + to.length > q) throw new HttpError(402, `This would go over this account's ${q.toLocaleString('en-NG')} emails a month.`);
    const servers = db.prepare("SELECT * FROM smtp_servers WHERE user_id = ? AND status = 'active'").all(user.id);
    if (!servers.length) throw new HttpError(409, 'This account has no active, tested SMTP server to send from. Add one under Email settings first.');
    const server = servers[0];
    db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(now(), apiKey.id);
    const results = [];
    for (const addr of to) {
      const r = await transport(server, vault.open(server.secret_enc), { to: addr, subject, text: text || undefined, html: html || undefined, fromName: server.sender_name, from: server.sender_email });
      db.prepare('INSERT INTO api_sends (api_key_id, user_id, to_email, status, error, created_at, sent_day) VALUES (?,?,?,?,?,?,?)')
        .run(apiKey.id, user.id, addr, r.ok ? 'sent' : 'failed', r.ok ? null : String(r.error ?? '').slice(0, 300), now(), today);
      results.push({ to: addr, ok: r.ok, error: r.ok ? null : r.error });
    }
    return { results };
  });

  // ---- groups and auto-replies
  route('GET', '/api/v1/groups', true, ({ user }) => ({ groups: db.prepare('SELECT g.id, g.name, (SELECT COUNT(*) FROM contacts c WHERE c.group_id = g.id) members FROM groups g WHERE g.user_id = ? ORDER BY g.name').all(user.id) }));
  route('POST', '/api/v1/groups', true, ({ user, body }) => {
    const name = String(body.name ?? '').trim().slice(0, 60);
    if (!name) throw bad('Give the group a name.');
    return { id: Number(db.prepare('INSERT INTO groups (user_id, name, created_at) VALUES (?,?,?)').run(user.id, name, now()).lastInsertRowid) };
  });
  route('DELETE', '/api/v1/groups/(\\d+)', true, ({ user, params }) => {
    const id = Number(params[0]);
    const r = tx(db, () => { db.prepare('UPDATE contacts SET group_id = NULL WHERE group_id = ? AND user_id = ?').run(id, user.id); return db.prepare('DELETE FROM groups WHERE id = ? AND user_id = ?').run(id, user.id); });
    if (!r.changes) throw new HttpError(404, 'Group not found.');
    return { ok: true };
  });
  // Sets a group's full membership in one call, instead of ticking contacts into it one at a time
  // from the Contacts page. Replaces the group's membership outright: a contact left off this list
  // is removed from the group (set back to "no group"), exactly like unchecking it would be.
  route('PUT', '/api/v1/groups/(\\d+)/members', true, ({ user, params, body }) => {
    const gid = Number(params[0]);
    if (!db.prepare('SELECT 1 x FROM groups WHERE id = ? AND user_id = ?').get(gid, user.id)) throw new HttpError(404, 'Group not found.');
    const ids = (Array.isArray(body.contact_ids) ? body.contact_ids : []).map(Number).filter(Number.isFinite);
    tx(db, () => {
      db.prepare('UPDATE contacts SET group_id = NULL WHERE group_id = ? AND user_id = ?').run(gid, user.id);
      for (const id of ids) db.prepare('UPDATE contacts SET group_id = ? WHERE id = ? AND user_id = ?').run(gid, id, user.id);
    });
    return { ok: true, members: ids.length };
  });
  route('PUT', '/api/v1/contacts/(\\d+)/group', true, ({ user, params, body }) => {
    const gid = body.group_id ? Number(body.group_id) : null;
    if (gid && !db.prepare('SELECT 1 FROM groups WHERE id = ? AND user_id = ?').get(gid, user.id)) throw bad('Choose one of your groups.');
    const r = db.prepare('UPDATE contacts SET group_id = ? WHERE id = ? AND user_id = ?').run(gid, Number(params[0]), user.id);
    if (!r.changes) throw new HttpError(404, 'Contact not found.');
    return { ok: true };
  });
  route('GET', '/api/v1/auto-replies', true, ({ user }) => ({ rules: db.prepare('SELECT id, keyword, reply, active FROM auto_replies WHERE user_id = ? ORDER BY id').all(user.id) }));
  route('POST', '/api/v1/auto-replies', true, ({ user, body }) => {
    const keyword = String(body.keyword ?? '').trim().toLowerCase().slice(0, 60);
    const reply = String(body.reply ?? '').trim().slice(0, 1000);
    if (!keyword) throw bad('Enter the word or phrase that triggers the reply.');
    if (OPT_OUT_WORDS.has(keyword.toUpperCase())) throw bad('That word is reserved for opting out.');
    if (!reply) throw bad('Write the reply.');
    return { id: Number(db.prepare('INSERT INTO auto_replies (user_id, keyword, reply, created_at) VALUES (?,?,?,?)').run(user.id, keyword, reply, now()).lastInsertRowid) };
  });
  route('PUT', '/api/v1/auto-replies/(\\d+)', true, ({ user, params, body }) => {
    const r = db.prepare('UPDATE auto_replies SET active = ? WHERE id = ? AND user_id = ?').run(body.active ? 1 : 0, Number(params[0]), user.id);
    if (!r.changes) throw new HttpError(404, 'Rule not found.');
    return { ok: true };
  });
  route('DELETE', '/api/v1/auto-replies/(\\d+)', true, ({ user, params }) => {
    const r = db.prepare('DELETE FROM auto_replies WHERE id = ? AND user_id = ?').run(Number(params[0]), user.id);
    if (!r.changes) throw new HttpError(404, 'Rule not found.');
    return { ok: true };
  });

  // ---- campaigns
  route('GET', '/api/v1/campaigns', true, ({ user, query }) => {
    const ch = query.get('channel');
    const rows = db.prepare(`SELECT c.id, c.name, c.channel, c.status, c.pause_reason, c.created_at,
      (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id) total,
      (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.status IN ('sent','delivered','read')) sent,
      (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.status = 'failed') failed
      FROM campaigns c WHERE c.user_id = ? AND c.kind = 'broadcast' ${ch === 'whatsapp' || ch === 'email' ? 'AND c.channel = ?' : ''} ORDER BY c.id DESC LIMIT 200`)
      .all(...(ch === 'whatsapp' || ch === 'email' ? [user.id, ch] : [user.id]));
    return { campaigns: rows };
  });
  /** Parsed and validated from the request body; shared by create and edit so a draft can be fully edited, not just text. */
  const campaignFields = (body, channel) => {
    const name = String(body.name ?? '').trim().slice(0, 120);
    const text = String(body.body ?? '').trim();
    if (!name) throw bad('Give the campaign a name.');
    if (!text || text.length > 4096) throw bad('Write a message of up to 4,096 characters.');
    const subject = channel === 'email' ? String(body.subject ?? '').trim().slice(0, 200) : null;
    if (channel === 'email' && !subject) throw bad('Add an email subject.');
    const template = channel === 'whatsapp' && body.template ? String(body.template).trim().slice(0, 100) : null;
    if (template && !/^[a-z0-9_]+$/.test(template)) throw bad('Template names use lowercase letters, numbers and underscores.');
    const variants = (Array.isArray(body.variants) ? body.variants : String(body.variants ?? '').split(/\r?\n/))
      .map((v) => String(v).trim()).filter(Boolean).slice(0, 9).map((v) => v.slice(0, 4096));
    const mediaUrl = body.media_url ? String(body.media_url).trim().slice(0, 2000) : null;
    if (mediaUrl && !/^https:\/\//.test(mediaUrl)) throw bad('Media must be a public https link.');
    const mediaType = mediaUrl ? (['image', 'video', 'document', 'audio'].includes(body.media_type) ? body.media_type : 'image') : null;
    const mediaCaption = mediaUrl && body.media_caption ? String(body.media_caption).trim().slice(0, 1024) : null;
    const pollOptions = (Array.isArray(body.poll_options) ? body.poll_options : String(body.poll_options ?? '').split(/\r?\n/))
      .map((v) => String(v).trim()).filter(Boolean).slice(0, 3).map((v) => v.slice(0, 20));
    if (pollOptions.length === 1) throw bad('Add at least two quick-reply options, or leave the field empty.');
    return { name, text, subject, template, variants, mediaUrl, mediaType, mediaCaption, pollOptions };
  };
  route('POST', '/api/v1/campaigns', true, ({ user, body }) => {
    const channel = body.channel;
    if (channel === 'email') throw bad('Email campaigns are created from the Email section.');
    if (channel !== 'whatsapp') throw bad('Choose WhatsApp.');
    const f = campaignFields(body, channel);
    const groupId = body.group_id ? Number(body.group_id) : null;
    if (groupId && !db.prepare('SELECT 1 FROM groups WHERE id = ? AND user_id = ?').get(groupId, user.id)) throw bad('Choose one of your groups.');
    const r = db.prepare('INSERT INTO campaigns (user_id, name, channel, subject, body, template, use_name, group_id, variants, media_url, media_type, media_caption, poll_options, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(user.id, f.name, channel, f.subject, f.text, f.template, body.use_name ? 1 : 0, groupId, JSON.stringify(f.variants), f.mediaUrl, f.mediaType, f.mediaCaption, JSON.stringify(f.pollOptions), now());
    return { id: Number(r.lastInsertRowid) };
  });
  route('PUT', '/api/v1/campaigns/(\\d+)', true, ({ user, params, body }) => {
    const c = ownCampaign(user, params[0]);
    if (c.status !== 'draft') throw new HttpError(409, 'Only a draft campaign can be edited. Pause or cancel it first.');
    const f = campaignFields(body, c.channel);
    const groupId = body.group_id ? Number(body.group_id) : null;
    if (groupId && !db.prepare('SELECT 1 FROM groups WHERE id = ? AND user_id = ?').get(groupId, user.id)) throw bad('Choose one of your groups.');
    db.prepare('UPDATE campaigns SET name=?, subject=?, body=?, template=?, use_name=?, group_id=?, variants=?, media_url=?, media_type=?, media_caption=?, poll_options=? WHERE id=?')
      .run(f.name, f.subject, f.text, f.template, body.use_name ? 1 : 0, groupId, JSON.stringify(f.variants), f.mediaUrl, f.mediaType, f.mediaCaption, JSON.stringify(f.pollOptions), c.id);
    return { ok: true };
  });
  route('GET', '/api/v1/campaigns/(\\d+)', true, ({ user, params }) => {
    const c = ownCampaign(user, params[0]);
    const messages = db.prepare(`SELECT m.id, m.status, m.error, m.sent_at, ct.name, ct.phone, ct.email FROM messages m
      JOIN contacts ct ON ct.id = m.contact_id WHERE m.campaign_id = ? ORDER BY m.id DESC LIMIT 50`).all(c.id);
    return { campaign: c, counts: counts(c.id), audience: c.status === 'draft' ? audience(user, c) : null, messages };
  });
  route('POST', '/api/v1/campaigns/(\\d+)/launch', true, ({ user, params, body }) => {
    const c = ownCampaign(user, params[0]);
    if (c.status !== 'draft') throw new HttpError(409, 'This campaign has already been launched.');
    if (env.REQUIRE_KEYS === '1' && !isAdminEmail(user.email) && !((user[c.channel + '_until'] ?? 0) > now())) throw new HttpError(402, `You need ${c.channel === 'whatsapp' ? 'WhatsApp' : 'Email'} access to launch this. Redeem an access key in Settings.`);
    const t = now();
    const scheduledAt = body?.scheduled_at ? Number(body.scheduled_at) : null;
    if (scheduledAt && scheduledAt > t) {
      db.prepare("UPDATE campaigns SET status='scheduled', scheduled_at=?, pause_reason=NULL WHERE id=?").run(scheduledAt, c.id);
      return { scheduled_at: scheduledAt };
    }
    const ids = eligibleIds(user, c.channel, c.group_id);
    if (!ids.length) throw bad('No eligible contacts. Contacts must have opted in, have a number or email, and not have had a campaign message in the last 7 days.');
    if (c.channel === 'whatsapp') {
      const q = quota(user).whatsapp_monthly;
      const monthStart = Date.parse(new Date(t).toISOString().slice(0, 8) + '01T00:00:00Z');
      const usedMonth = db.prepare("SELECT COUNT(*) n FROM messages WHERE user_id = ? AND channel = 'whatsapp' AND sent_at >= ? AND status IN ('sent','delivered','read')").get(user.id, monthStart).n;
      const queuedNow = db.prepare("SELECT COUNT(*) n FROM messages WHERE user_id = ? AND channel = 'whatsapp' AND status = 'queued'").get(user.id).n;
      if (usedMonth + queuedNow + ids.length > q) throw new HttpError(402, `This would go over your plan's ${q.toLocaleString('en-NG')} WhatsApp messages a month. You have used ${usedMonth.toLocaleString('en-NG')}. Upgrade your plan or send to fewer people.`);
    }
    tx(db, () => {
      queueMessages(db, c, user.id, ids, t);
      db.prepare("UPDATE campaigns SET status='running', launched_at=?, pause_reason=NULL WHERE id=?").run(t, c.id);
    });
    return { queued: ids.length };
  });
  route('POST', '/api/v1/campaigns/(\\d+)/cancel-schedule', true, ({ user, params }) => {
    const c = ownCampaign(user, params[0]);
    if (c.status !== 'scheduled') throw new HttpError(409, 'This campaign is not scheduled.');
    db.prepare("UPDATE campaigns SET status='draft', scheduled_at=NULL WHERE id=?").run(c.id);
    return { ok: true };
  });
  route('POST', '/api/v1/campaigns/(\\d+)/pause', true, ({ user, params }) => {
    const c = ownCampaign(user, params[0]);
    if (c.status !== 'running') throw new HttpError(409, 'Only a running campaign can be paused.');
    db.prepare("UPDATE campaigns SET status='paused', pause_reason='Paused by you.' WHERE id=?").run(c.id);
    return { ok: true };
  });
  route('POST', '/api/v1/campaigns/(\\d+)/resume', true, ({ user, params }) => {
    const c = ownCampaign(user, params[0]);
    if (c.status !== 'paused') throw new HttpError(409, 'Only a paused campaign can be resumed.');
    db.prepare("UPDATE campaigns SET status='running', pause_reason=NULL WHERE id=?").run(c.id);
    return { ok: true };
  });

  // ---- dashboard and limits
  route('GET', '/api/v1/dashboard', true, ({ user }) => {
    const s = settingsFor(user.id);
    const today = localDate(now(), s.tz);
    const one = (sql, ...a) => db.prepare(sql).get(...a).n;
    const sentToday = (ch) => one("SELECT COUNT(*) n FROM messages WHERE user_id=? AND channel=? AND status='sent' AND sent_day=?", user.id, ch, today);
    const age = (ch) => {
      const f = db.prepare("SELECT MIN(sent_at) m FROM messages WHERE user_id=? AND channel=? AND status='sent'").get(user.id, ch).m;
      return f ? Math.floor((now() - f) / 86400000) : 0;
    };
    return {
      contacts: one('SELECT COUNT(*) n FROM contacts WHERE user_id=?', user.id),
      opted_in: one('SELECT COUNT(*) n FROM contacts WHERE user_id=? AND opted_in=1 AND opted_out_at IS NULL', user.id),
      opted_out: one('SELECT COUNT(*) n FROM contacts WHERE user_id=? AND opted_out_at IS NOT NULL', user.id),
      campaigns: one('SELECT COUNT(*) n FROM campaigns WHERE user_id=?', user.id),
      running: one("SELECT COUNT(*) n FROM campaigns WHERE user_id=? AND status='running'", user.id),
      failed: one("SELECT COUNT(*) n FROM messages WHERE user_id=? AND status='failed'", user.id),
      today: { whatsapp: { sent: sentToday('whatsapp'), cap: dailyCap(s, age('whatsapp')) }, email: { sent: db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE user_id = ? AND sent_day = ? AND status IN ('sent','delivered','bounced')").get(user.id, today).n, cap: db.prepare("SELECT COALESCE(SUM(daily_limit),0) n FROM smtp_servers WHERE user_id = ? AND status = 'active'").get(user.id).n } },
    };
  });
  route('GET', '/api/v1/channels/(whatsapp|email)/summary', true, ({ user, params }) => {
    const ch = params[0], s = settingsFor(user.id), t = now();
    const tot = db.prepare(`SELECT COALESCE(SUM(status IN ('sent','delivered','read')),0) sent, COALESCE(SUM(status IN ('delivered','read')),0) delivered,
      COALESCE(SUM(status='read'),0) read_, COALESCE(SUM(status='failed'),0) failed, COALESCE(SUM(status='queued'),0) queued
      FROM messages WHERE user_id = ? AND channel = ?`).get(user.id, ch);
    const today = localDate(t, s.tz);
    const sentToday = db.prepare("SELECT COUNT(*) n FROM messages WHERE user_id=? AND channel=? AND status IN ('sent','delivered','read') AND sent_day=?").get(user.id, ch, today).n;
    const first = db.prepare("SELECT MIN(sent_at) m FROM messages WHERE user_id=? AND channel=? AND status IN ('sent','delivered','read')").get(user.id, ch).m;
    const ageDays = first ? Math.floor((t - first) / 86400000) : 0;
    const days = Array.from({ length: 14 }, (_, i) => localDate(t - (13 - i) * 86400000, s.tz));
    const per = Object.fromEntries(db.prepare("SELECT sent_day d, COUNT(*) n FROM messages WHERE user_id=? AND channel=? AND status IN ('sent','delivered','read') AND sent_day >= ? GROUP BY sent_day").all(user.id, ch, days[0]).map((r) => [r.d, r.n]));
    const failures = db.prepare("SELECT COALESCE(error,'Unknown reason') reason, COUNT(*) n FROM messages WHERE user_id=? AND channel=? AND status='failed' GROUP BY reason ORDER BY n DESC LIMIT 5").all(user.id, ch);
    const col = ch === 'whatsapp' ? 'phone' : 'email';
    const reachable = db.prepare(`SELECT COUNT(*) n FROM contacts WHERE user_id=? AND opted_in=1 AND opted_out_at IS NULL AND ${col} IS NOT NULL`).get(user.id).n;
    return {
      totals: tot, reachable,
      daily: days.map((d) => ({ day: d, sent: per[d] ?? 0 })),
      failures,
      pace: { cap: dailyCap(s, ageDays), sent_today: sentToday, age_days: ageDays, warming_up: ageDays < s.warmDays, steady_cap: s.steadyDaily, hours: s.hours, gap_sec: s.gapSec, batch_size: s.batchSize, batch_pause_min: s.batchPauseMin, tz: s.tz },
    };
  });
  route('GET', '/api/v1/settings/limits', true, ({ user }) => ({ limits: settingsFor(user.id), ceilings: CEILINGS }));
  route('GET', '/api/v1/usage', true, ({ user }) => {
    const q = quota(user);
    const monthStart = Date.parse(new Date(now()).toISOString().slice(0, 8) + '01T00:00:00Z');
    const contactsUsed = db.prepare('SELECT COUNT(*) n FROM contacts WHERE user_id = ?').get(user.id).n;
    const waUsed = db.prepare("SELECT COUNT(*) n FROM messages WHERE user_id = ? AND channel = 'whatsapp' AND sent_at >= ? AND status IN ('sent','delivered','read')").get(user.id, monthStart).n;
    const emUsed = db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE user_id = ? AND submitted_at >= ? AND status IN ('sent','delivered','bounced')").get(user.id, monthStart).n;
    const fin = (n) => (Number.isFinite(n) ? n : null); // Infinity (admins, custom plans) can't survive JSON
    return {
      contacts: { used: contactsUsed, limit: fin(q.contacts) },
      whatsapp_monthly: { used: waUsed, limit: fin(q.whatsapp_monthly) },
      email_monthly: { used: emUsed, limit: fin(q.email_monthly) },
    };
  });

  // Queue a reply for each tenant that has a matching rule and an opted-in contact with this number. The drip engine sends it.
  const autoReply = (phone, text) => {
    for (const ct of db.prepare('SELECT id, user_id FROM contacts WHERE phone = ? AND opted_in = 1 AND opted_out_at IS NULL').all(phone)) {
      const rule = db.prepare('SELECT reply FROM auto_replies WHERE user_id = ? AND active = 1 AND instr(?, keyword) > 0 ORDER BY length(keyword) DESC LIMIT 1').get(ct.user_id, text);
      if (!rule) continue;
      let camp = db.prepare("SELECT id FROM campaigns WHERE user_id = ? AND kind = 'auto'").get(ct.user_id);
      if (!camp) camp = { id: Number(db.prepare("INSERT INTO campaigns (user_id, name, channel, body, status, kind, created_at) VALUES (?, 'Auto-replies', 'whatsapp', '', 'running', 'auto', ?)").run(ct.user_id, now()).lastInsertRowid) };
      db.prepare("INSERT INTO messages (campaign_id, contact_id, user_id, channel, created_at, body) VALUES (?,?,?,'whatsapp',?,?)").run(camp.id, ct.id, ct.user_id, now(), rule.reply);
      db.prepare("UPDATE campaigns SET status='running' WHERE id=?").run(camp.id);
    }
  };

  // ---- WhatsApp webhook (Meta)
  route('GET', '/api/v1/webhooks/whatsapp', false, ({ query }) => {
    const ok = env.WA_VERIFY_TOKEN && query.get('hub.mode') === 'subscribe' && query.get('hub.verify_token') === env.WA_VERIFY_TOKEN;
    if (!ok) throw new HttpError(403, 'Forbidden.');
    return { raw: String(query.get('hub.challenge') ?? '') };
  });
  route('POST', '/api/v1/webhooks/whatsapp', false, ({ req, raw }) => {
    if (!env.WA_APP_SECRET) throw new HttpError(503, 'Webhook is not configured.');
    const given = String(req.headers['x-hub-signature-256'] ?? '');
    const expected = 'sha256=' + createHmac('sha256', env.WA_APP_SECRET).update(raw).digest('hex');
    const a = Buffer.from(given), b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError(401, 'Bad signature.');
    let payload; try { payload = JSON.parse(raw); } catch { throw bad('Invalid JSON.'); }
    for (const entry of payload.entry ?? []) for (const ch of entry.changes ?? []) {
      const v = ch.value ?? {};
      for (const m of v.messages ?? []) {
        const text = String(m.text?.body ?? '').trim().toUpperCase();
        const phone = normalizePhone(m.from);
        // One platform number per tenant is assumed in this slice, so an opt-out applies to every tenant's matching contact.
        if (phone && OPT_OUT_WORDS.has(text)) { db.prepare('UPDATE contacts SET opted_out_at = ? WHERE phone = ? AND opted_out_at IS NULL').run(now(), phone); continue; }
        if (phone && text) autoReply(phone, text.toLowerCase());
      }
      for (const st of v.statuses ?? []) {
        const map = { delivered: 'delivered', read: 'read', failed: 'failed' };
        if (map[st.status] && st.id) db.prepare("UPDATE messages SET status = ?, error = COALESCE(?, error) WHERE provider_id = ? AND status IN ('sent','delivered')")
          .run(map[st.status], st.errors?.[0]?.title ?? null, st.id);
      }
    }
    return { ok: true };
  });

  // ---- email module (SMTP servers, campaigns, tracking, deliverability)
  const vault = makeVault(db, env);
  const EMAIL_DEFAULTS = { sender_name: '', sender_email: '', reply_to: '', default_smtp_id: null, tz: 'Africa/Lagos', track_opens: 1, track_clicks: 1, footer_text: '', cfg: { min_gap: 3, max_gap: 8, pause_after: 0, pause_minutes: 10, per_hour: 0, per_day: 0, auto_resume: true, window: null } };
  const emailSettings = (uid) => { const row = db.prepare('SELECT json FROM email_settings WHERE user_id = ?').get(uid); let o = {}; try { o = row ? JSON.parse(row.json) : {}; } catch { /* ignore */ } delete o.webhook_secret; return { ...EMAIL_DEFAULTS, ...o, cfg: { ...EMAIL_DEFAULTS.cfg, ...(o.cfg ?? {}) } }; };
  const transport = emailSend ?? ((s, pass, mail) => smtpSend({ host: s.host, port: s.port, encryption: s.encryption, auth: s.auth, user: s.username, pass, ...mail }));
  const DEFAULT_QUOTA = { email_monthly: 1000, storage_mb: 20, verify_monthly: 500, contacts: 1000, whatsapp_monthly: 1000 };
  const RANK_QUOTA = [
    { email_monthly: 5000, storage_mb: 50, verify_monthly: 2000, contacts: 1000, whatsapp_monthly: 5000 },
    { email_monthly: 15000, storage_mb: 150, verify_monthly: 6000, contacts: 2500, whatsapp_monthly: 15000 },
    { email_monthly: 40000, storage_mb: 400, verify_monthly: 15000, contacts: 5000, whatsapp_monthly: 40000 },
    { email_monthly: 100000, storage_mb: 1000, verify_monthly: 40000, contacts: 10000, whatsapp_monthly: 100000 },
  ];
  const quota = (user) => {
    if (isAdminEmail(user.email)) return { email_monthly: Infinity, storage_mb: Infinity, verify_monthly: Infinity, contacts: Infinity, whatsapp_monthly: Infinity };
    if (!user.plan_id) return DEFAULT_QUOTA;
    const saved = (kvGet(db, 'plan_quotas') ?? {})[user.plan_id];
    const rank = db.prepare('SELECT COUNT(*) n FROM plans WHERE custom = 0 AND (sort < (SELECT sort FROM plans WHERE id = ?) OR (sort = (SELECT sort FROM plans WHERE id = ?) AND id < ?))').get(user.plan_id, user.plan_id, user.plan_id).n;
    const custom = db.prepare('SELECT custom FROM plans WHERE id = ?').get(user.plan_id)?.custom;
    return { ...(custom ? { email_monthly: 1000000, storage_mb: 5000, verify_monthly: 200000, contacts: 1000000, whatsapp_monthly: 1000000 } : RANK_QUOTA[Math.min(rank, RANK_QUOTA.length - 1)]), ...(saved ?? {}) };
  };
  const emailCtx = { quota, kvGet, kvSet, db, route, HttpError, bad, now, env, tx, vault, send: transport, baseUrl: env.BASE_URL || '', isAdminEmail, emailSettings, resolver };
  registerEmailCore(emailCtx);
  registerEmailExtra(emailCtx);

  // ---- request handling
  const readBody = (req, limit = 3_000_000) => new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'Request too large.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
  const HEADERS = {
    'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY',
    // Firebase's Google sign-in popup flow loads https://apis.google.com/js/api.js itself (the
    // gapi loader it uses for the auth helper/iframe) — without it in script-src, the popup fails
    // partway through with a generic "auth/internal-error" and no clearer message from Firebase.
    'content-security-policy': "default-src 'self'; script-src 'self' https://www.gstatic.com https://apis.google.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self' https://*.googleapis.com https://apis.google.com; frame-src https://*.firebaseapp.com https://accounts.google.com; img-src 'self' data: https: ; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  };
  const send = (res, status, data, type = 'application/json; charset=utf-8') => {
    res.writeHead(status, { ...HEADERS, 'content-type': type, 'cache-control': 'no-store' });
    res.end(typeof data === 'string' ? data : JSON.stringify(data));
  };

  return async function handle(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        let user = null, apiKey = null;
        if (r.auth === 'apikey') {
          const given = String(req.headers['x-api-key'] ?? '');
          if (!given) throw new HttpError(401, 'Provide an x-api-key header.');
          const k = db.prepare("SELECT * FROM api_keys WHERE key_hash = ? AND status = 'active'").get(hashApiKey(given));
          if (!k) throw new HttpError(401, 'That API key is not valid or has been revoked.');
          apiKey = { id: k.id, scopes: k.scopes.split(',') };
          user = db.prepare('SELECT * FROM users WHERE id = ?').get(k.user_id);
          if (!user) throw new HttpError(401, 'That API key is not valid or has been revoked.');
        } else if (r.auth) {
          const h = String(req.headers.authorization ?? '');
          const p = verifyToken(h.startsWith('Bearer ') ? h.slice(7) : '', secret, now);
          user = p && db.prepare('SELECT * FROM users WHERE id = ?').get(p.uid);
          if (!user) throw new HttpError(401, 'Sign in to continue.');
          if (r.auth === 'admin' && !isAdminEmail(user.email)) throw new HttpError(403, 'Only administrators can do that.');
        }
        let raw = '', body = {};
        if (req.method === 'POST' || req.method === 'PUT') {
          raw = await readBody(req, url.pathname === '/api/v1/email/files' ? 16_000_000 : 3_000_000);
          if (raw && !url.pathname.startsWith('/api/v1/webhooks/') && !url.pathname.startsWith('/u/')) {
            try { body = JSON.parse(raw); } catch { throw bad('Invalid JSON.'); }
            if (body === null || typeof body !== 'object') throw bad('Invalid JSON.');
          }
        }
        const out = await r.fn({ req, user, apiKey, body, raw, params: m.slice(1), query: url.searchParams });
        if (out?.redirect) { res.writeHead(302, { ...HEADERS, location: out.redirect, 'cache-control': 'no-store' }); return res.end(); }
        if (out?.binary) {
          let data = out.binary.data;
          if (!data) { try { data = await readFile(out.binary.file); } catch { throw new HttpError(404, 'Not found.'); } }
          res.writeHead(200, { ...HEADERS, 'content-type': out.binary.type, 'cache-control': out.binary.file ? 'public, max-age=86400' : 'no-store' });
          return res.end(data);
        }
        if (out?.download) { res.writeHead(200, { ...HEADERS, 'content-type': out.download.type, 'content-disposition': `attachment; filename="${out.download.name}"`, 'cache-control': 'no-store' }); return res.end(out.download.data); }
        if (out?.page) return send(res, 200, out.page, MIME['.html']);
        if (out?.raw !== undefined) return send(res, 200, out.raw, 'text/plain; charset=utf-8');
        return send(res, 200, out);
      }
      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
        const rel = url.pathname === '/' ? '/index.html' : url.pathname;
        const file = path.normalize(path.join(PUBLIC_DIR, rel));
        if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, 'Not found.');
        try {
          let data = await readFile(file);
          if (rel === '/index.html') {
            data = Buffer.from(data.toString('utf8').replace('src="/app.js"', `src="/app.js?v=${await getAppJsVersion()}"`));
          }
          // Every deploy restarts this process, but our host's CDN caches these files at the edge for
          // hours regardless of that restart (see getAppJsVersion above) — so without this header, a
          // visitor (or anything else fetching these URLs directly, bare query string or not) can be
          // served code from hours or days ago with no sign anything is wrong. no-cache forces a
          // revalidation check on every request instead of trusting a cached copy blindly.
          res.writeHead(200, { ...HEADERS, 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache, must-revalidate' });
          return res.end(data);
        } catch { /* fall through to 404 */ }
      }
      throw new HttpError(404, 'Not found.');
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      console.error(e);
      return send(res, 500, { error: 'Something went wrong on our side. Try again.' });
    }
  };
}
