import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { openDb, seedAdmins, seedPlans } from '../server/db.js';
import { createApp } from '../server/app.js';
import { verifyFirebaseToken } from '../server/firebase.js';
import { mockProvider, mockPaystack } from '../server/providers.js';

let server, base, token, db, mailer, clock = Date.UTC(2026, 10, 9, 9, 0, 0);
const env = { WA_APP_SECRET: 'shh', WA_VERIFY_TOKEN: 'verify-me', FIREBASE_PROJECT_ID: 'outreachly-test', FIREBASE_CONFIG_JSON: '{"apiKey":"test","appId":"test"}', ALLOW_PRIVATE_SMTP: '1' };
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = publicKey.export({ type: 'spki', format: 'pem' });
const mkToken = (claims, key = privateKey) => {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${h}.${p}.${createSign('RSA-SHA256').update(h + '.' + p).sign(key, 'base64url')}`;
};
const good = (o = {}) => ({ aud: 'outreachly-test', iss: 'https://securetoken.google.com/outreachly-test', sub: 'u1', email: 'ayobola.adedayo@gmail.com', email_verified: true, name: 'Ayobola', iat: Math.floor(clock / 1000) - 5, exp: Math.floor(clock / 1000) + 3600, ...o });
const call = async (path, { method = 'GET', body, tok = token, raw, headers = {} } = {}) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json };
};

before(async () => {
  db = openDb();
  seedPlans(db);
  seedAdmins(db, ['Ayobola.Adedayo@gmail.com']);
  const p = mockProvider(); mailer = p;
  server = http.createServer(createApp({ db, providers: { whatsapp: p, email: p, paystack: mockPaystack() }, env, secret: 'test-secret', now: () => clock, verifyIdToken: (t) => verifyFirebaseToken(t, { projectId: env.FIREBASE_PROJECT_ID, getKey: async () => pem, now: clock }) }));
  await new Promise((r) => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
  token = (await call('/api/v1/auth/dev-login', { method: 'POST', tok: null, body: { email: 'ada@example.com', name: 'Ada' } })).json.token;
});
after(() => server.close());

test('protected routes need a valid token', async () => {
  assert.equal((await call('/api/v1/contacts', { tok: null })).status, 401);
  assert.equal((await call('/api/v1/contacts', { tok: 'garbage.token' })).status, 401);
});

test('contacts: validation, duplicates and consent', async () => {
  assert.equal((await call('/api/v1/contacts', { method: 'POST', body: { channel: 'whatsapp', name: 'X', phone: '12' } })).status, 400);
  const ok = await call('/api/v1/contacts', { method: 'POST', body: { channel: 'whatsapp', name: 'Tolu Bakare', phone: '0803 111 2222', opted_in: true } });
  assert.equal(ok.status, 200);
  assert.equal((await call('/api/v1/contacts', { method: 'POST', body: { channel: 'whatsapp', name: 'Dup', phone: '+2348031112222' } })).status, 409);
  await call('/api/v1/contacts', { method: 'POST', body: { channel: 'whatsapp', name: 'No Consent', phone: '0803 333 4444' } });
  assert.equal((await call('/api/v1/contacts/import', { method: 'POST', body: { channel: 'whatsapp', csv: 'name,phone\nA,0803 555 6666' } })).status, 400);   // consent required
  const imp = await call('/api/v1/contacts/import', { method: 'POST', body: { channel: 'whatsapp', consent: true, csv: 'name,phone\nAde,0803 555 6666\nBad,12\nTolu,0803 111 2222' } });
  assert.deepEqual({ a: imp.json.added, d: imp.json.duplicates, i: imp.json.invalid }, { a: 1, d: 1, i: 1 });
  // WhatsApp and email are two separate address books: importing "Ade" for email too makes a second,
  // independent contact row, not an update to the WhatsApp one.
  const impEmail = await call('/api/v1/contacts/import', { method: 'POST', body: { channel: 'email', consent: true, csv: 'name,email\nAde,ade@x.com' } });
  assert.equal(impEmail.json.added, 1);
});

test('whatsapp and email contacts are fully separate books, not one shared record', async () => {
  const wa = (await call('/api/v1/contacts?channel=whatsapp')).json.contacts;
  const em = (await call('/api/v1/contacts?channel=email')).json.contacts;
  assert.ok(wa.every((c) => c.phone && !c.email));                          // whatsapp book never carries an email
  assert.ok(em.every((c) => c.email && !c.phone));                          // email book never carries a phone
  assert.ok(!wa.some((c) => em.some((e) => e.id === c.id)));                 // disjoint ids: no shared row
  // A file with both columns, imported into the email book, must ignore the phone column entirely —
  // the other channel's field never leaks across, even when the source data has it.
  const mixed = await call('/api/v1/contacts/import', { method: 'POST', body: { channel: 'email', consent: true, csv: 'name,phone,email\nZainab,0803 999 1111,zainab@x.com' } });
  assert.equal(mixed.json.added, 1);
  const z = db.prepare("SELECT phone, email, channel FROM contacts WHERE email = 'zainab@x.com'").get();
  assert.deepEqual({ phone: z.phone, email: z.email, channel: z.channel }, { phone: null, email: 'zainab@x.com', channel: 'email' });
  assert.equal((await call('/api/v1/contacts', { method: 'POST', body: { channel: 'whatsapp' } })).status, 400);  // readChannel/validation still requires a value
  assert.equal((await call('/api/v1/contacts', { method: 'POST', body: { channel: 'sms', name: 'X', phone: '0803 000 0000' } })).status, 400); // unknown channel refused
});

test('sample data: admin-only, seeds fake WhatsApp and email contacts, and they can never be targeted by a real send', async () => {
  const adm = await adminToken();
  assert.equal((await call('/api/v1/admin/sample-data', { method: 'POST' })).status, 403);     // customers cannot seed
  assert.equal((await call('/api/v1/admin/sample-data', { method: 'DELETE' })).status, 403);
  const seeded = await call('/api/v1/admin/sample-data', { method: 'POST', tok: adm });
  assert.equal(seeded.status, 200);
  assert.equal(seeded.json.added, 12);                                                          // 6 WhatsApp + 6 email
  assert.equal((await call('/api/v1/admin/sample-data', { method: 'POST', tok: adm })).json.added, 0); // re-seeding is a no-op, not duplicates
  const rows = db.prepare("SELECT channel, phone, email FROM contacts WHERE source = 'sample'").all();
  assert.equal(rows.length, 12);
  assert.ok(rows.filter((r) => r.channel === 'whatsapp').every((r) => r.phone && !r.email));
  assert.ok(rows.filter((r) => r.channel === 'email').every((r) => r.email && !r.phone && r.email.endsWith('@example.com')));
  // Safety guarantee: even though sample contacts are opted in, a real broadcast must never reach them —
  // the admin's own audience count stays 0 for both channels while only sample contacts exist.
  const waCamp = await call('/api/v1/campaigns', { method: 'POST', tok: adm, body: { name: 'Demo', channel: 'whatsapp', body: 'Hi' } });
  assert.equal((await call('/api/v1/campaigns/' + waCamp.json.id, { tok: adm })).json.audience.eligible, 0);
  assert.equal((await call('/api/v1/email/audience/preview', { method: 'POST', tok: adm, body: { audience: { type: 'all' } } })).json.recipients, 0);
  const cleared = await call('/api/v1/admin/sample-data', { method: 'DELETE', tok: adm });
  assert.equal(cleared.json.removed, 12);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM contacts WHERE source = 'sample'").get().n, 0);
});

test('campaign lifecycle: audience excludes non-consented contacts, launch queues, pause and resume', async () => {
  const c = await call('/api/v1/campaigns', { method: 'POST', body: { name: 'Promo', channel: 'whatsapp', body: 'Hello {{name}}' } });
  const id = c.json.id;
  const d = await call('/api/v1/campaigns/' + id);
  assert.equal(d.json.audience.eligible, 2);                       // Tolu + Ade, not the contact without consent
  assert.equal(d.json.audience.estimated_cost_usd, 0.12);
  assert.equal(d.json.audience.estimated_cost_ngn, 170);
  assert.equal((await call(`/api/v1/campaigns/${id}/pause`, { method: 'POST' })).status, 409);
  assert.equal((await call(`/api/v1/campaigns/${id}/launch`, { method: 'POST' })).json.queued, 2);
  assert.equal((await call(`/api/v1/campaigns/${id}/launch`, { method: 'POST' })).status, 409);
  assert.equal((await call(`/api/v1/campaigns/${id}/pause`, { method: 'POST' })).status, 200);
  assert.equal((await call(`/api/v1/campaigns/${id}/resume`, { method: 'POST' })).status, 200);
  // a second campaign inside 7 days finds nobody left to message
  const c2 = await call('/api/v1/campaigns', { method: 'POST', body: { name: 'Again', channel: 'whatsapp', body: 'Hi' } });
  assert.equal((await call(`/api/v1/campaigns/${c2.json.id}/launch`, { method: 'POST' })).status, 400);
});

test('tenants cannot see each other\'s data', async () => {
  const other = (await call('/api/v1/auth/dev-login', { method: 'POST', tok: null, body: { email: 'bayo@example.com' } })).json.token;
  assert.equal((await call('/api/v1/contacts?channel=whatsapp', { tok: other })).json.contacts.length, 0);
  assert.equal((await call('/api/v1/campaigns/1', { tok: other })).status, 404);
});

test('email campaigns need a subject and unsubscribe links opt the contact out', async () => {
  assert.equal((await call('/api/v1/campaigns', { method: 'POST', body: { name: 'E', channel: 'email', body: 'x' } })).status, 400);
  const tok = db.prepare("SELECT unsub_token t FROM contacts WHERE email = 'ade@x.com'").get().t;
  const page = await fetch(`${base}/u/${tok}`);
  assert.match(await page.text(), /Unsubscribe me/);                       // a link click only asks for confirmation
  assert.equal(db.prepare("SELECT opted_out_at o FROM contacts WHERE email = 'ade@x.com'").get().o, null);
  const r = await fetch(`${base}/u/${tok}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
  assert.equal(r.status, 200);
  assert.match(await r.text(), /unsubscribed/);
  assert.ok(db.prepare("SELECT opted_out_at o FROM contacts WHERE email = 'ade@x.com'").get().o);
});

test('WhatsApp webhook: verification, signature check, STOP opt-out and delivery receipts', async () => {
  assert.equal((await call('/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1', { tok: null })).status, 403);
  assert.equal((await call('/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=abc', { tok: null })).json, 'abc');
  const payload = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from: '2348031112222', text: { body: ' stop ' } }], statuses: [{ id: 'wamid.1', status: 'delivered' }] } }] }] });
  assert.equal((await call('/api/v1/webhooks/whatsapp', { method: 'POST', tok: null, raw: payload, headers: { 'x-hub-signature-256': 'sha256=bad' } })).status, 401);
  db.prepare("UPDATE messages SET status='sent', provider_id='wamid.1' WHERE id = 1").run();
  const sig = 'sha256=' + createHmac('sha256', 'shh').update(payload).digest('hex');
  assert.equal((await call('/api/v1/webhooks/whatsapp', { method: 'POST', tok: null, raw: payload, headers: { 'x-hub-signature-256': sig } })).status, 200);
  assert.ok(db.prepare("SELECT opted_out_at o FROM contacts WHERE phone = '2348031112222'").get().o);
  assert.equal(db.prepare('SELECT status FROM messages WHERE id = 1').get().status, 'delivered');
});

test('groups: group sends reach only members; auto-replies queue a reply for a matching inbound message', async () => {
  const g = (await call('/api/v1/groups', { method: 'POST', body: { name: 'VIP' } })).json.id;
  const ck = (await call('/api/v1/contacts', { method: 'POST', body: { channel: 'whatsapp', name: 'Kemi Balogun', phone: '0803 777 8888', opted_in: true } })).json.id;
  assert.equal((await call('/api/v1/contacts/' + ck + '/group', { method: 'PUT', body: { group_id: g } })).status, 200);
  assert.equal((await call('/api/v1/groups')).json.groups[0].members, 1);
  assert.equal((await call('/api/v1/campaigns', { method: 'POST', body: { name: 'X', channel: 'whatsapp', body: 'Hi', group_id: 9999 } })).status, 400);
  const c = (await call('/api/v1/campaigns', { method: 'POST', body: { name: 'VIP promo', channel: 'whatsapp', body: 'Hi {{name}}', group_id: g } })).json.id;
  assert.equal((await call('/api/v1/campaigns/' + c)).json.audience.eligible, 1);
  assert.equal((await call('/api/v1/auto-replies', { method: 'POST', body: { keyword: 'stop', reply: 'x' } })).status, 400);
  const rule = (await call('/api/v1/auto-replies', { method: 'POST', body: { keyword: 'price', reply: 'Plans start at N4,900.' } })).json.id;
  const payload = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from: '2348037778888', text: { body: 'What is the Price?' } }] } }] }] });
  const sig = 'sha256=' + createHmac('sha256', 'shh').update(payload).digest('hex');
  assert.equal((await call('/api/v1/webhooks/whatsapp', { method: 'POST', tok: null, raw: payload, headers: { 'x-hub-signature-256': sig } })).status, 200);
  const q = db.prepare("SELECT body, status FROM messages WHERE contact_id = ? AND body IS NOT NULL").get(ck);
  assert.deepEqual({ ...q }, { body: 'Plans start at N4,900.', status: 'queued' });
  assert.ok(!(await call('/api/v1/campaigns')).json.campaigns.some((x) => x.name === 'Auto-replies'));   // hidden from broadcasts
  await call('/api/v1/auto-replies/' + rule, { method: 'DELETE' });
  assert.equal((await call('/api/v1/auto-replies')).json.rules.length, 0);
});

test('groups: bulk "add contacts" sets a group\'s whole membership, including taking people back out', async () => {
  const g = (await call('/api/v1/groups', { method: 'POST', body: { name: 'Launch list' } })).json.id;
  const a = (await call('/api/v1/contacts', { method: 'POST', body: { channel: 'whatsapp', name: 'A', phone: '0803 000 0001', opted_in: true } })).json.id;
  const b = (await call('/api/v1/contacts', { method: 'POST', body: { channel: 'whatsapp', name: 'B', phone: '0803 000 0002', opted_in: true } })).json.id;
  assert.equal((await call('/api/v1/groups/999999/members', { method: 'PUT', body: { contact_ids: [a] } })).status, 404);
  assert.equal((await call('/api/v1/groups/' + g + '/members', { method: 'PUT', body: { contact_ids: [a, b] } })).json.members, 2);
  assert.equal((await call('/api/v1/groups')).json.groups.find((x) => x.id === g).members, 2);
  assert.equal((await call('/api/v1/groups/' + g + '/members', { method: 'PUT', body: { contact_ids: [a] } })).json.members, 1);
  assert.equal((await call('/api/v1/groups')).json.groups.find((x) => x.id === g).members, 1);
});

test('profile: a customer fills in phone and business name once, after Google only gives a name and email', async () => {
  const tok = (await call('/api/v1/auth/google', { method: 'POST', tok: null, body: { idToken: mkToken(good({ email: 'profile-test@example.com', sub: 'u-profile' })) } })).json.token;
  let me = (await call('/api/v1/auth/me', { tok })).json.user;
  assert.equal(me.needs_profile, true);
  assert.equal((await call('/api/v1/profile', { method: 'PUT', tok, body: { phone: '', business_name: 'Acme' } })).status, 400);
  assert.equal((await call('/api/v1/profile', { method: 'PUT', tok, body: { phone: '0803 123 4567', business_name: 'Acme Ltd' } })).status, 200);
  me = (await call('/api/v1/auth/me', { tok })).json.user;
  assert.equal(me.needs_profile, false);
  assert.equal(me.phone, '0803 123 4567');
  assert.equal(me.business_name, 'Acme Ltd');
  const adm = await adminToken();
  assert.ok((await call('/api/v1/admin/overview', { tok: adm })).json.customers.some((c) => c.email === 'profile-test@example.com' && c.business_name === 'Acme Ltd'));
});

test('admin: "view as" opens a real session for that customer, without touching their account, and refuses another admin', async () => {
  const adm = await adminToken();
  const custTok = (await call('/api/v1/auth/google', { method: 'POST', tok: null, body: { idToken: mkToken(good({ email: 'viewas-test@example.com', sub: 'u-viewas' })) } })).json.token;
  const custId = (await call('/api/v1/auth/me', { tok: custTok })).json.user.id;
  assert.equal((await call('/api/v1/admin/customers/' + custId + '/view-as', { method: 'POST', tok: custTok })).status, 403);
  const r = await call('/api/v1/admin/customers/' + custId + '/view-as', { method: 'POST', tok: adm });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.email, 'viewas-test@example.com');
  assert.equal(r.json.user.role, 'customer');
  const whoAmI = (await call('/api/v1/auth/me', { tok: r.json.token })).json.user;
  assert.equal(whoAmI.email, 'viewas-test@example.com');
  assert.equal((await call('/api/v1/admin/customers/999999/view-as', { method: 'POST', tok: adm })).status, 404);
});

const adminToken = async () => (await call('/api/v1/auth/google', { method: 'POST', tok: null, body: { idToken: mkToken(good()) } })).json.token;

test('access keys: admin generates and emails keys, the customer redeems once, wrong email is refused', async () => {
  const admin = (await call('/api/v1/auth/dev-login', { method: 'POST', tok: null, body: { email: 'someone@x.com' } })).status; // admin emails cannot use test login
  assert.equal(admin, 200);
  const adm = await adminToken();
  assert.equal((await call('/api/v1/admin/keys', { method: 'POST', body: { days: 30, emails: 'a@b.com' } })).status, 403);   // customers cannot
  assert.equal((await call('/api/v1/admin/keys', { method: 'POST', tok: adm, body: { days: 0 } })).status, 400);
  const plan = (await call('/api/v1/plans', { tok: null })).json.plans[0];
  const made = await call('/api/v1/admin/keys', { method: 'POST', tok: adm, body: { days: 30, plan_id: plan.id, emails: 'ada@example.com, other@example.com' } });
  assert.equal(made.status, 200);
  assert.equal(made.json.issued.length, 2);
  assert.ok(made.json.issued.every((k) => k.emailed && /^OUT-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(k.code)));
  const mail = mailer.log.find((m) => m.to === 'ada@example.com');
  assert.ok(mail.body.includes(made.json.issued[0].code) && mail.subject.includes('access key'));
  const listed = (await call('/api/v1/admin/keys', { tok: adm })).json.keys;
  assert.ok(!JSON.stringify(listed).includes(made.json.issued[0].code));   // the full key is never stored or listed
  const other = made.json.issued[1].code;
  assert.equal((await call('/api/v1/keys/redeem', { method: 'POST', body: { code: other } })).status, 403);   // issued to another email
  const ok = await call('/api/v1/keys/redeem', { method: 'POST', body: { code: made.json.issued[0].code.toLowerCase() } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.user.plan, plan.name);
  assert.ok(ok.json.user.whatsapp_until > clock && ok.json.user.email_until > clock);   // default key gives both
  assert.ok(ok.json.user.plan_expires_at > clock);
  assert.equal((await call('/api/v1/keys/redeem', { method: 'POST', body: { code: made.json.issued[0].code } })).status, 404);   // single use
  assert.equal((await call('/api/v1/admin/keys', { method: 'POST', tok: adm, body: { days: 5, channels: [] } })).status, 400);
  const waOnly = (await call('/api/v1/admin/keys', { method: 'POST', tok: adm, body: { days: 5, channels: ['whatsapp'], emails: 'ada@example.com' } })).json.issued[0];
  assert.ok(mailer.log.at(-1).body.includes('WhatsApp access') && !mailer.log.at(-1).body.includes('WhatsApp and Email'));
  const before = (await call('/api/v1/auth/me')).json.user;
  const after = (await call('/api/v1/keys/redeem', { method: 'POST', body: { code: waOnly.code } })).json.user;
  assert.equal(after.email_until, before.email_until);                       // email untouched
  assert.equal(after.whatsapp_until, before.whatsapp_until + 5 * 86400000);  // WhatsApp extended
  env.REQUIRE_KEYS = '1';
  const t2 = (await call('/api/v1/auth/dev-login', { method: 'POST', tok: null, body: { email: 'noaccess@example.com' } })).json.token;
  const cid = (await call('/api/v1/campaigns', { method: 'POST', tok: t2, body: { name: 'N', channel: 'whatsapp', body: 'Hi' } })).json.id;
  assert.equal((await call(`/api/v1/campaigns/${cid}/launch`, { method: 'POST', tok: t2 })).status, 402);   // no key, no launch
  delete env.REQUIRE_KEYS;
  const bulk = await call('/api/v1/admin/keys', { method: 'POST', tok: adm, body: { days: 7, count: 3 } });
  assert.equal(bulk.json.issued.length, 3);
});

test('static files are served and path traversal is refused', async () => {
  assert.equal((await fetch(base + '/tokens.css')).status, 200);
  assert.equal((await fetch(base + '/../package.json')).status, 404);
  assert.equal((await fetch(base + '/%2e%2e/package.json')).status, 404);
});

test('roles: customers are customers, the whitelisted email is an admin, and typing an admin email is not enough', async () => {
  const me = await call('/api/v1/auth/me');
  assert.equal(me.json.user.role, 'customer');
  assert.equal((await call('/api/v1/auth/dev-login', { method: 'POST', tok: null, body: { email: 'ayobola.adedayo@gmail.com' } })).status, 403);
});

test('Google sign-in: a valid token makes the whitelisted email an admin; forged or wrong tokens are refused', async () => {
  const sign = (claims, key) => call('/api/v1/auth/google', { method: 'POST', tok: null, body: { idToken: mkToken(claims, key) } });
  const r = await sign(good());
  assert.equal(r.status, 200);
  assert.equal(r.json.user.role, 'admin');
  const cust = await sign(good({ email: 'newcustomer@example.com', sub: 'u2' }));
  assert.equal(cust.json.user.role, 'customer');
  assert.equal((await sign(good(), generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey)).status, 401);   // forged signature
  assert.equal((await sign(good({ email_verified: false }))).status, 401);
  assert.equal((await sign(good({ aud: 'someone-else' }))).status, 401);
  assert.equal((await sign(good({ exp: Math.floor(clock / 1000) - 10 }))).status, 401);
});

test('admin console: customers are refused, admins can list, add, edit and remove administrators', async () => {
  const admin = (await call('/api/v1/auth/google', { method: 'POST', tok: null, body: { idToken: mkToken(good()) } })).json.token;
  for (const path of ['/api/v1/admin/overview', '/api/v1/admin/admins']) assert.equal((await call(path)).status, 403);   // `token` is a customer
  assert.equal((await call('/api/v1/admin/admins', { method: 'POST', body: { email: 'evil@x.com' } })).status, 403);
  const ov = await call('/api/v1/admin/overview', { tok: admin });
  assert.equal(ov.status, 200);
  assert.ok(ov.json.customers.some((c) => c.email === 'ada@example.com'));
  assert.ok(!ov.json.customers.some((c) => c.email === 'ayobola.adedayo@gmail.com'));
  assert.equal((await call('/api/v1/admin/admins', { method: 'POST', tok: admin, body: { email: 'Bayo@Example.com' } })).status, 200);
  assert.equal((await call('/api/v1/admin/admins', { method: 'POST', tok: admin, body: { email: 'bayo@example.com' } })).status, 409);
  assert.equal((await call('/api/v1/admin/admins/bayo%40example.com', { method: 'PUT', tok: admin, body: { email: 'bayo2@example.com' } })).status, 200);
  const list = (await call('/api/v1/admin/admins', { tok: admin })).json.admins.map((a) => a.email);
  assert.deepEqual(list.sort(), ['ayobola.adedayo@gmail.com', 'bayo2@example.com']);
  assert.equal((await call('/api/v1/admin/admins/bayo2%40example.com', { method: 'DELETE', tok: admin })).status, 200);
  assert.equal((await call('/api/v1/admin/admins/ayobola.adedayo%40gmail.com', { method: 'DELETE', tok: admin })).status, 409);   // last admin
  // a removed admin loses access immediately
  await call('/api/v1/admin/admins', { method: 'POST', tok: admin, body: { email: 'temp@example.com' } });
  const temp = (await call('/api/v1/auth/google', { method: 'POST', tok: null, body: { idToken: mkToken(good({ email: 'temp@example.com', sub: 'u3' })) } })).json.token;
  assert.equal((await call('/api/v1/admin/admins', { tok: temp })).status, 200);
  await call('/api/v1/admin/admins/temp%40example.com', { method: 'DELETE', tok: admin });
  assert.equal((await call('/api/v1/admin/admins', { tok: temp })).status, 403);
});

test('admin: onboard a customer directly, no key to generate or redeem', async () => {
  const adm = await adminToken();
  assert.equal((await call('/api/v1/admin/customers', { method: 'POST', body: { email: 'new1@example.com' } })).status, 403);  // customers cannot
  assert.equal((await call('/api/v1/admin/customers', { method: 'POST', tok: adm, body: {} })).status, 400);                   // email required
  assert.equal((await call('/api/v1/admin/customers', { method: 'POST', tok: adm, body: { email: 'ayobola.adedayo@gmail.com' } })).status, 400); // can't onboard an admin as a customer
  const made = await call('/api/v1/admin/customers', { method: 'POST', tok: adm, body: { email: 'Onboarded@Example.com', name: 'Yemi', plan_id: 1, days: 30 } });
  assert.equal(made.status, 200);
  assert.deepEqual({ created: made.json.created, plan: made.json.plan }, { created: true, plan: 'Starter' });
  // the account is live immediately — signing in with that Google email picks up the plan and access, no key
  const tok = (await call('/api/v1/auth/google', { method: 'POST', tok: null, body: { idToken: mkToken(good({ email: 'onboarded@example.com', sub: 'u-onboarded' })) } })).json.token;
  const me = (await call('/api/v1/auth/me', { tok })).json.user;
  assert.equal(me.plan, 'Starter');
  assert.ok(me.whatsapp_until > clock && me.email_until > clock);
  // onboarding the same email again updates the existing account instead of creating a second one
  const again = await call('/api/v1/admin/customers', { method: 'POST', tok: adm, body: { email: 'onboarded@example.com', plan_id: 2, days: 10, channels: ['email'] } });
  assert.equal(again.json.created, false);
  assert.equal(again.json.id, made.json.id);
});

test('own-SMTP discount: a customer with a verified SMTP server gets money off their plan, not a managed-sending bill', async () => {
  const adm = await adminToken();
  await call('/api/v1/admin/customers', { method: 'POST', tok: adm, body: { email: 'discount-test@example.com', plan_id: 1, days: 30 } }); // Starter, ₦4,900/mo, ₦49,900/yr
  const tok = (await call('/api/v1/auth/google', { method: 'POST', tok: null, body: { idToken: mkToken(good({ email: 'discount-test@example.com', sub: 'u-discount' })) } })).json.token;
  const before = (await call('/api/v1/auth/me', { tok })).json.user;
  assert.deepEqual({ price: before.plan_price_ngn, applied: before.own_smtp_discount_applied, final: before.discounted_price_ngn }, { price: 4900, applied: false, final: 4900 }); // no discount without a server
  assert.equal(before.own_smtp_discount_pct, 10); // the configured rate is shown even before it applies, so customers know what to aim for
  const srv = await call('/api/v1/email/smtp-servers', { method: 'POST', tok, body: { name: 'Mine', host: 'smtp.example.test', port: 587, username: 'u', password: 'secret-pass', sender_email: 'hello@discount-test.test', sender_name: 'Me', daily_limit: 100 } });
  const after1 = (await call('/api/v1/auth/me', { tok })).json.user;
  assert.equal(after1.own_smtp_discount_applied, false);                                         // connected but not yet verified — no discount yet
  db.prepare("UPDATE smtp_servers SET status = 'active', tested_ok = 1 WHERE id = ?").run(srv.json.id);
  const after2 = (await call('/api/v1/auth/me', { tok })).json.user;
  assert.deepEqual({ applied: after2.own_smtp_discount_applied, final: after2.discounted_price_ngn, annual: after2.discounted_annual_price_ngn }, { applied: true, final: 4410, annual: 44910 }); // 10% off once verified
  // admin can change the discount rate, and it is reflected immediately
  await call('/api/v1/admin/email/managed', { method: 'PUT', tok: adm, body: { own_smtp_discount_pct: 20 } });
  assert.equal((await call('/api/v1/auth/me', { tok })).json.user.discounted_price_ngn, 3920);
  await call('/api/v1/admin/email/managed', { method: 'PUT', tok: adm, body: { own_smtp_discount_pct: 10 } }); // restore, so later tests see the default
});

test('billing: a customer subscribes and pays by card, with no key to generate or redeem', async () => {
  const tok = (await call('/api/v1/auth/google', { method: 'POST', tok: null, body: { idToken: mkToken(good({ email: 'billing-test@example.com', sub: 'u-billing' })) } })).json.token;
  const before = (await call('/api/v1/auth/me', { tok })).json.user;
  assert.equal(before.plan, null);
  const list = await call('/api/v1/billing/plans', { tok });
  assert.equal(list.json.card_available, true);
  const starter = list.json.plans.find((p) => p.name === 'Starter');
  assert.equal(starter.checkout_price_ngn, 4900);
  // airtime is announced but refused: nothing to redeem or generate, just "coming soon"
  assert.equal((await call('/api/v1/billing/checkout', { method: 'POST', tok, body: { plan_id: starter.id, period: 'month', method: 'airtime' } })).status, 409);
  const co = await call('/api/v1/billing/checkout', { method: 'POST', tok, body: { plan_id: starter.id, period: 'month', method: 'card' } });
  assert.equal(co.status, 200);
  assert.ok(co.json.authorization_url.includes(co.json.reference));
  assert.equal(db.prepare('SELECT status FROM payments WHERE reference = ?').get(co.json.reference).status, 'pending');
  const ver = await call('/api/v1/billing/verify', { method: 'POST', tok, body: { reference: co.json.reference } });
  assert.equal(ver.status, 200);
  assert.equal(ver.json.ok, true);
  const after = (await call('/api/v1/auth/me', { tok })).json.user;
  assert.equal(after.plan, 'Starter');
  assert.ok(after.whatsapp_until > clock && after.email_until > clock);
  // verifying the same reference again is a no-op, not a second activation
  const ver2 = await call('/api/v1/billing/verify', { method: 'POST', tok, body: { reference: co.json.reference } });
  assert.deepEqual(ver2.json, { ok: true, already: true });
  // someone else's reference is refused
  const otherTok = (await call('/api/v1/auth/google', { method: 'POST', tok: null, body: { idToken: mkToken(good({ email: 'billing-test-2@example.com', sub: 'u-billing-2' })) } })).json.token;
  assert.equal((await call('/api/v1/billing/verify', { method: 'POST', tok: otherTok, body: { reference: co.json.reference } })).status, 404);
});

test('billing: without a Paystack key configured, checkout says so plainly instead of offering a card form that cannot work', async () => {
  const p = mockProvider();
  const noPaystack = http.createServer(createApp({ db, providers: { whatsapp: p, email: p }, env, secret: 'test-secret', now: () => clock, verifyIdToken: (t) => verifyFirebaseToken(t, { projectId: env.FIREBASE_PROJECT_ID, getKey: async () => pem, now: clock }) }));
  await new Promise((r) => noPaystack.listen(0, r));
  const base2 = 'http://127.0.0.1:' + noPaystack.address().port;
  const call2 = async (path, opts) => { const r = await fetch(base2 + path, { method: opts?.method ?? 'GET', headers: { 'content-type': 'application/json', ...(opts?.tok ? { authorization: 'Bearer ' + opts.tok } : {}) }, body: opts?.body ? JSON.stringify(opts.body) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
  const list = await call2('/api/v1/billing/plans', { tok: token });
  assert.equal(list.json.card_available, false);
  assert.equal((await call2('/api/v1/billing/checkout', { method: 'POST', tok: token, body: { plan_id: 1, period: 'month', method: 'card' } })).status, 503);
  noPaystack.close();
});

test('channel dashboard: totals, pace and 14-day history for WhatsApp', async () => {
  const r = await call('/api/v1/channels/whatsapp/summary');
  assert.equal(r.status, 200);
  assert.equal(r.json.daily.length, 14);
  assert.equal(r.json.pace.cap, 10);                        // first day of a new number
  assert.equal(r.json.pace.warming_up, true);
  assert.ok(r.json.totals.queued >= 1);                     // the launched campaign from earlier
  assert.equal((await call('/api/v1/channels/sms/summary')).status, 404);
  assert.equal((await call('/api/v1/channels/email/summary', { tok: null })).status, 401);
});

test('plans: public list shows only active plans in naira; only admins can change them', async () => {
  const pub = await call('/api/v1/plans', { tok: null });
  assert.deepEqual(pub.json.plans.map((p) => [p.name, p.price_ngn]), [['Starter', 4900], ['Growth', 14900], ['Pro', 24900], ['Business', 39900], ['Enterprise', 0]]);
  assert.equal((await call('/api/v1/admin/plans', { method: 'POST', body: { name: 'X', price_ngn: 1 } })).status, 403);   // customer
  const admin = (await call('/api/v1/auth/google', { method: 'POST', tok: null, body: { idToken: mkToken(good()) } })).json.token;
  assert.equal((await call('/api/v1/admin/plans', { method: 'POST', tok: admin, body: { name: 'Bad', price_ngn: 12.5 } })).status, 400);
  const made = await call('/api/v1/admin/plans', { method: 'POST', tok: admin, body: { name: 'Trial', price_ngn: 0, features: 'One user\n50 emails/month', sort: 0 } });
  assert.equal(made.status, 200);
  assert.equal(pub.json.plans[0].annual_price_ngn, 49900);
  assert.equal(pub.json.plans[4].custom, true);
  await call('/api/v1/admin/plans/' + made.json.id, { method: 'PUT', tok: admin, body: { name: 'Trial', price_ngn: 0, features: ['One user'], active: false } });
  assert.equal((await call('/api/v1/plans', { tok: null })).json.plans.length, 5);                       // inactive plans are hidden
  assert.equal((await call('/api/v1/admin/plans', { tok: admin })).json.plans.length, 6);
  assert.equal((await call('/api/v1/admin/plans/' + made.json.id, { method: 'DELETE', tok: admin })).status, 200);
});
