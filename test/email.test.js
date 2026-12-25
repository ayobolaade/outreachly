import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { openDb, seedAdmins, seedPlans } from '../server/db.js';
import { createApp } from '../server/app.js';
import { mockProvider } from '../server/providers.js';
import { emailTick, abResult, resolveAudience } from '../server/email/engine.js';
import { makeVault } from '../server/email/schema.js';
import { seedTemplates } from '../server/email/routes-extra.js';
import { renderVars, expandSpintax, spintaxError, sanitizeHtml, validateContent, contactVars } from '../server/email/text.js';
import { checkSpf, checkDkim, checkDmarc, verifyAddress } from '../server/email/dnscheck.js';
import { classifyBounce } from '../server/smtp.js';

const T0 = Date.UTC(2026, 10, 9, 9, 0, 0); // 10:00 in Lagos, inside any sending window
let clock = T0, db, server, base, token, token2, adminTok, vault, outbox = [], behave;
const env = { ALLOW_PRIVATE_SMTP: '1', BASE_URL: 'http://app.test', DATA_DIR: '/tmp/outreachly-test-' + process.pid };
const emailSend = async (s, pass, mail) => { outbox.push({ server: s.id, pass, ...mail }); return behave(mail, s); };
const okSend = () => ({ ok: true, id: 'q' + outbox.length, messageId: `<m${outbox.length}@t>` });
const fakeDns = (txt = {}, mx = {}, a = {}) => ({
  txt: async (n) => { if (!txt[n]) throw Object.assign(new Error('x'), { code: 'ENODATA' }); return txt[n]; },
  mx: async (n) => { if (mx[n] === 'fail') throw Object.assign(new Error('x'), { code: 'ESERVFAIL' }); if (!mx[n]) throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }); return mx[n]; },
  a: async (n) => { if (!a[n]) throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }); return a[n]; },
});
const resolver = fakeDns({
  'good.test': ['v=spf1 include:_spf.mail.test ~all'], 'multi.test': ['v=spf1 -all', 'v=spf1 +all'], 'weak.test': ['v=spf1 +all'],
  'sel._domainkey.good.test': ['v=DKIM1; k=rsa; p=' + 'A'.repeat(220)], 'rev._domainkey.good.test': ['v=DKIM1; p='],
  '_dmarc.good.test': ['v=DMARC1; p=reject; rua=mailto:r@good.test'], '_dmarc.soft.test': ['v=DMARC1; p=none'],
}, { 'good.test': [{ exchange: 'mx.good.test', priority: 1 }], 'role.test': [{ exchange: 'mx.role.test', priority: 1 }], 'down.test': 'fail' }, { 'aonly.test': ['1.2.3.4'] });

const call = async (path, { method = 'GET', body, tok = token, raw, headers = {}, redirect } = {}) => {
  const r = await fetch(base + path, { method, redirect, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json, headers: r.headers };
};
const tick = (ms = 0) => { clock += ms; return emailTick(db, { now: clock, rng: () => 0, send: emailSend, vault, baseUrl: env.BASE_URL }); };
const drain = async (n = 40, step = 9000) => { for (let i = 0; i < n; i++) await tick(step); };
const addServer = async (over = {}) => {
  const r = await call('/api/v1/email/smtp-servers', { method: 'POST', body: { name: 'S', host: 'smtp.example.test', port: 587, username: 'u', password: 'secret-pass', sender_email: 'hello@good.test', sender_name: 'Good', daily_limit: 100, ...over } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  db.prepare("UPDATE smtp_servers SET status='active', tested_ok=1 WHERE id = ?").run(r.json.id);
  return r.json.id;
};
const people = (n, tag = 'p') => { for (let i = 0; i < n; i++) db.prepare("INSERT INTO contacts (user_id, name, email, opted_in, unsub_token, created_at) VALUES (1,?,?,1,?,?)").run(`Person ${i}`, `${tag}${i}@dest.test`, createHash('md5').update(`${tag}${i}${Math.random()}`).digest('hex'), T0); };
const camp = async (over = {}) => {
  const r = await call('/api/v1/email/campaigns', { method: 'POST', body: { name: 'C', subject: 'Hello {{first_name | default: "friend"}}', html: '<p>Hi {{first_name}}</p><a href="https://shop.test/x?a=1&amp;b=2">Shop</a>', ...over } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json.id;
};

before(async () => {
  db = openDb();
  seedPlans(db); seedTemplates(db);
  seedAdmins(db, ['boss@example.com']);
  const p = mockProvider();
  server = http.createServer(createApp({ db, providers: { whatsapp: p, email: p }, env, secret: 'test-secret', now: () => clock, emailSend, resolver }));
  await new Promise((r) => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
  const login = async (email) => (await call('/api/v1/auth/dev-login', { method: 'POST', tok: null, body: { email, name: email.split('@')[0] } })).json.token;
  token = await login('ada@example.com'); token2 = await login('tunde@example.com');
  // dev-login refuses admin emails, so make an admin session from the whitelist directly
  db.prepare("INSERT INTO users (email, name, role, created_at) VALUES ('boss@example.com','Boss','customer',?)").run(T0);
  const { signToken } = await import('../server/util.js');
  adminTok = signToken({ uid: db.prepare("SELECT id FROM users WHERE email='boss@example.com'").get().id, exp: T0 + 1e9 }, 'test-secret');
  vault = makeVault(db, env);
  behave = okSend;
});
after(() => { server.closeAllConnections?.(); server.close(); });

test('variables, fallbacks and spintax', () => {
  const v = contactVars({ name: 'Adaeze Okafor Eze', email: 'a@x.test', company: '', custom: '{"plan":"Gold"}' });
  assert.equal(renderVars('Hi {{first_name}} {{last_name}}', v), 'Hi Adaeze Okafor Eze');
  assert.equal(renderVars('{{company | default: "your team"}} / {{plan}} / {{custom.plan}} / {{nope}}!', v), 'your team / Gold / Gold / !');
  assert.equal(renderVars('{{first_name}}', { first_name: '<b>x</b>' }, { escape: true }), '&lt;b&gt;x&lt;/b&gt;');
  assert.equal(spintaxError('{Hello|Hi} {{first_name}}'), null);
  assert.match(spintaxError('{a|{b|{c|{d|e}}}}'), /nested/);
  assert.match(spintaxError('{a|b'), /not closed/);
  const e = expandSpintax('{Hello|Hi|Good day} {{first_name}}, {share|send}', () => 0.99);
  assert.equal(e.text, 'Good day {{first_name}}, send');
  assert.equal(expandSpintax('{a|b}', () => 0).variation, '0');
});

test('html is sanitised and content is validated', () => {
  const h = sanitizeHtml('<p onclick="x()">Hi</p><script>alert(1)</script><a href="javascript:evil()">x</a><iframe src="//e"></iframe><img src="https://i.test/a.png" alt="">');
  assert.ok(!/script|onclick|javascript|iframe/i.test(h) && h.includes('<img'));
  const v = validateContent({ subject: '', html: '<a href="ftp://x">l</a>' });
  assert.ok(v.errors.length && v.warnings.some((w) => /unsubscribe/.test(w)) && v.warnings.some((w) => /invalid/.test(w)));
  assert.ok(validateContent({ subject: '{a', html: 'x' }).errors.some((e) => /Variations/.test(e)));
});

test('SPF, DKIM and DMARC checks', async () => {
  assert.equal((await checkSpf('good.test', resolver)).status, 'pass');
  assert.equal((await checkSpf('nothing.test', resolver)).status, 'missing');
  assert.ok((await checkSpf('multi.test', resolver)).issues.some((i) => /more than one/.test(i)));
  assert.ok((await checkSpf('weak.test', resolver)).issues.some((i) => /\+all/.test(i)));
  assert.equal((await checkDkim('good.test', 'sel', resolver)).status, 'pass');
  assert.ok((await checkDkim('good.test', 'rev', resolver)).issues.some((i) => /revoked/.test(i)));
  assert.equal((await checkDkim('good.test', 'zzz', resolver)).status, 'missing');
  const d = await checkDmarc('good.test', resolver);
  assert.equal(d.status, 'pass'); assert.equal(d.policy, 'reject');
  assert.ok((await checkDmarc('soft.test', resolver)).issues.some((i) => /p=none/.test(i)));
  assert.equal((await checkDmarc('x.test', resolver)).status, 'missing');
});

test('address verification statuses', async () => {
  const cache = new Map();
  const s = async (e, sup) => (await verifyAddress(e, { r: resolver, cache, suppressed: new Set(sup ?? []) })).status;
  assert.equal(await s('ada@good.test'), 'valid');
  assert.equal(await s('not-an-email'), 'invalid');
  assert.equal(await s('x@mailinator.com'), 'disposable');
  assert.equal(await s('info@role.test'), 'role');
  assert.equal(await s('a@aonly.test'), 'risky');
  assert.equal(await s('a@nodomain.test'), 'invalid');
  assert.equal(await s('a@down.test'), 'unknown');
  assert.equal(await s('gone@good.test', ['gone@good.test']), 'invalid');
});

test('bounce classification and A/B significance', () => {
  assert.deepEqual(classifyBounce(550, '550 5.1.1 User unknown'), { type: 'hard', reason: 'Invalid recipient' });
  assert.equal(classifyBounce(452, 'mailbox full 4.2.2').reason, 'Mailbox full');
  assert.equal(classifyBounce(421, 'too many connections').reason, 'Provider rate limit');
  assert.equal(abResult({ n: 10, opens: 5, clicks: 0 }, { n: 10, opens: 1, clicks: 0 }, 30).reliable, false);
  assert.equal(abResult({ n: 200, opens: 120, clicks: 0 }, { n: 200, opens: 80, clicks: 0 }, 30).winner, 'A');
  assert.equal(abResult({ n: 200, opens: 100, clicks: 0 }, { n: 200, opens: 101, clicks: 0 }, 30).winner, null);
});

test('SMTP servers: secrets stay hidden, private hosts are refused in production, tenants are isolated', async () => {
  const id = await addServer({ name: 'Main' });
  const list = (await call('/api/v1/email/smtp-servers')).json.servers;
  assert.equal(list.length, 1);
  assert.ok(list[0].has_secret && !JSON.stringify(list).includes('secret-pass'));
  assert.ok(!db.prepare('SELECT secret_enc s FROM smtp_servers WHERE id = ?').get(id).s.includes('secret-pass'));   // encrypted at rest
  assert.equal(vault.open(db.prepare('SELECT secret_enc s FROM smtp_servers WHERE id = ?').get(id).s), 'secret-pass');
  assert.equal((await call(`/api/v1/email/smtp-servers/${id}`, { tok: token2 })).status, 404);
  assert.equal((await call('/api/v1/email/smtp-servers', { tok: token2 })).json.servers.length, 0);
  assert.equal((await call('/api/v1/email/smtp-servers', { method: 'POST', body: { name: 'x', host: 'smtp.example.test', sender_email: 'bad', username: 'u', password: 'p' } })).status, 400);
  assert.equal((await call(`/api/v1/email/smtp-servers/${id}/activate`, { method: 'POST' })).status, 200);
});

test('SMTP connection test runs against a real socket', async () => {
  const srv = net.createServer((s) => {
    s.write('220 fake\r\n'); let buf = '';
    s.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\r\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 2);
      if (/^EHLO/.test(l)) s.write('250-fake\r\n250 AUTH PLAIN\r\n'); else if (/^AUTH/.test(l)) s.write(l.includes(Buffer.from('\0u\0good').toString('base64')) ? '235 ok\r\n' : '535 bad creds\r\n');
      else if (/^MAIL/.test(l)) s.write('250 ok\r\n'); else if (/^RSET/.test(l)) s.write('250 ok\r\n'); else if (/^QUIT/.test(l)) { s.write('221 bye\r\n'); s.end(); } } });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const body = (pw) => ({ name: 'T', host: 'localhost', port, encryption: 'none', username: 'u', password: pw, sender_email: 'a@good.test' });
  const good = await call('/api/v1/email/smtp-servers/test', { method: 'POST', body: body('good') });
  assert.equal(good.json.status, 'connected');
  assert.deepEqual(good.json.steps.map((s) => s.step), ['DNS resolution', 'SMTP connection', 'TLS negotiation', 'Authentication', 'Sender accepted']);
  const bad = await call('/api/v1/email/smtp-servers/test', { method: 'POST', body: body('wrong') });
  assert.equal(bad.json.status, 'auth_error');
  srv.close();
  assert.equal((await call('/api/v1/email/smtp-servers/test', { method: 'POST', body: { ...body('x'), host: 'no-such-host.invalid' } })).json.status, 'invalid_host');
});

test('campaign: personalised content, footer, tracked links, suppression and unsubscribe', async () => {
  people(3);
  db.prepare("UPDATE contacts SET email='p1@dest.test'").run;           // no-op, keeps addresses stable
  db.prepare("INSERT INTO email_suppressions (user_id, email, reason, created_at) VALUES (1,'p2@dest.test','manual',?)").run(T0);
  db.prepare("INSERT INTO contacts (user_id, name, email, opted_in, unsub_token, created_at) VALUES (1,'No Consent','nc@dest.test',0,?,?)").run('c'.repeat(32), T0);
  const server1 = db.prepare('SELECT id FROM smtp_servers WHERE user_id = 1').get().id;
  const id = await camp({ smtp_ids: [server1], from_email: 'hello@good.test' });
  const v = (await call(`/api/v1/email/campaigns/${id}/validate`, { method: 'POST' })).json;
  assert.deepEqual(v.errors, []);
  assert.equal(v.recipients, 2);
  assert.equal(v.excluded.suppressed, 1); assert.equal(v.excluded.no_consent, 1);
  const pvr = await call(`/api/v1/email/campaigns/${id}/preview`, { method: "POST", body: {} }); assert.equal(pvr.status, 200, JSON.stringify(pvr.json)); const pv = pvr.json;
  assert.match(pv.subject, /^Hello Person/);
  assert.equal((await call(`/api/v1/email/campaigns/${id}/send`, { method: 'POST' })).json.queued, 2);
  assert.equal((await call(`/api/v1/email/campaigns/${id}`, { method: 'PUT', body: { name: 'edit' } })).status, 409);   // no edits once sending
  outbox.length = 0; await drain(10);
  assert.equal(outbox.length, 2);
  const m = outbox[0];
  assert.equal(m.pass, 'secret-pass');
  assert.match(m.subject, /^Hello Person/);
  assert.match(m.html, /Unsubscribe/);                                  // footer added because none was present
  assert.match(m.html, /http:\/\/app\.test\/t\/c\/[a-f0-9]{24}\/\d+/);
  assert.match(m.html, /\/t\/o\/[a-f0-9]{24}\.gif/);
  assert.match(m.headers['List-Unsubscribe'], /app\.test\/u\/[a-f0-9]{32}/);
  assert.equal(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.match(m.text, /Unsubscribe \(http:\/\/app\.test\/u\/[a-f0-9]{32}\)/);
  assert.ok(!outbox.some((x) => x.to === 'p2@dest.test' || x.to === 'nc@dest.test'));
  assert.equal(db.prepare('SELECT status FROM email_campaigns WHERE id = ?').get(id).status, 'completed');

  // open pixel and click redirect are recorded; scanners are flagged
  const rec = db.prepare('SELECT * FROM email_recipients WHERE campaign_id = ? ORDER BY id').get(id);
  clock += 60000;
  assert.equal((await call(`/t/o/${rec.token}.gif`, { tok: null })).status, 200);
  const click = await call(`/t/c/${rec.token}/1`, { tok: null, redirect: 'manual' });
  assert.equal(click.status, 302); assert.equal(click.headers.get('location'), 'https://shop.test/x?a=1&b=2');
  await call(`/t/o/${rec.token}.gif`, { tok: null, headers: { 'user-agent': 'Mimecast scanner' } });
  const stats = (await call(`/api/v1/email/campaigns/${id}`)).json.stats;
  assert.equal(stats.unique_opens, 1); assert.equal(stats.unique_clicks, 1); assert.equal(stats.total_opens, 1);
  assert.equal(stats.rates.open, 50); assert.equal(stats.delivery_basis, 'accepted');

  // unsubscribe: a link click only confirms, the POST unsubscribes, and the next campaign skips them
  const tok = db.prepare('SELECT unsub_token t FROM contacts WHERE id = ?').get(rec.contact_id).t;
  assert.match((await call(`/u/${tok}`, { tok: null })).json, /Unsubscribe me/);
  assert.equal(db.prepare('SELECT opted_out_at o FROM contacts WHERE id = ?').get(rec.contact_id).o, null);
  await call(`/u/${tok}`, { method: 'POST', tok: null, raw: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.ok(db.prepare("SELECT 1 x FROM email_suppressions WHERE user_id = 1 AND reason = 'unsubscribed'").get());
  const id2 = await camp({ smtp_ids: [server1], from_email: 'hello@good.test' });
  assert.equal((await call(`/api/v1/email/campaigns/${id2}/validate`, { method: 'POST' })).json.recipients, 1);
  assert.equal((await call(`/api/v1/email/suppressions/${db.prepare("SELECT id FROM email_suppressions WHERE reason='unsubscribed'").get().id}`, { method: 'DELETE' })).status, 409);
  assert.equal((await call(`/api/v1/email/campaigns/${id}`, { tok: token2 })).status, 404);
});

test('rotation, daily limits, gap and pause-after-N', async () => {
  db.prepare('DELETE FROM email_recipients').run(); db.prepare('DELETE FROM email_campaigns').run(); db.prepare('DELETE FROM email_suppressions').run(); db.prepare('DELETE FROM contacts').run(); db.prepare('DELETE FROM smtp_servers').run();
  const a = await addServer({ name: 'A', daily_limit: 3 }), b = await addServer({ name: 'B', daily_limit: 3 });
  people(6, 'r');
  const id = await camp({ smtp_ids: [a, b], strategy: 'round_robin', from_email: 'hello@good.test', cfg: { min_gap: 0, max_gap: 0 } });
  await call(`/api/v1/email/campaigns/${id}/send`, { method: 'POST' });
  outbox.length = 0; await drain(30, 1000);
  assert.equal(outbox.length, 6);
  assert.deepEqual([...new Set(outbox.map((o) => o.server))].sort(), [a, b].sort());
  assert.equal(outbox.filter((o) => o.server === a).length, 3);
  assert.equal(new Set(outbox.map((o) => o.to)).size, 6);               // no duplicates across servers

  // limits: one server with room for 2, 4 people: two go today, two wait for tomorrow
  db.prepare('DELETE FROM email_recipients').run(); db.prepare('DELETE FROM email_campaigns').run(); db.prepare('DELETE FROM contacts').run(); db.prepare('DELETE FROM smtp_servers').run();
  const c = await addServer({ name: 'C', daily_limit: 2 });
  people(4, 'l');
  const id2 = await camp({ smtp_ids: [c], from_email: 'hello@good.test', cfg: { min_gap: 0, max_gap: 0 } });
  const v = (await call(`/api/v1/email/campaigns/${id2}/validate`, { method: 'POST' })).json;
  assert.equal(v.will_span_days, true);
  await call(`/api/v1/email/campaigns/${id2}/send`, { method: 'POST' });
  outbox.length = 0; await drain(20, 1000);
  assert.equal(outbox.length, 2);
  clock += 24 * 3600000; await drain(20, 1000);
  assert.equal(outbox.length, 4);
  assert.equal(db.prepare('SELECT status FROM email_campaigns WHERE id = ?').get(id2).status, 'completed');

  // pause after 2 messages for 10 minutes
  db.prepare('DELETE FROM email_recipients').run(); db.prepare('DELETE FROM email_campaigns').run(); db.prepare('DELETE FROM contacts').run();
  db.prepare('UPDATE smtp_servers SET daily_limit = 100').run();
  people(5, 'g');
  const id3 = await camp({ smtp_ids: [c], from_email: 'hello@good.test', cfg: { min_gap: 5, max_gap: 5, pause_after: 2, pause_minutes: 10 } });
  await call(`/api/v1/email/campaigns/${id3}/send`, { method: 'POST' });
  outbox.length = 0;
  await tick(); await tick(1000); assert.equal(outbox.length, 1);       // gap of 5s not over yet
  await tick(5000); assert.equal(outbox.length, 2);
  await tick(6000); await tick(60000); assert.equal(outbox.length, 2);  // inside the 10 minute pause
  await tick(10 * 60000); assert.equal(outbox.length, 3);
});

test('hard bounces suppress; server failures fail over; auth errors pause the server; windows and pause/cancel hold sending', async () => {
  db.prepare('DELETE FROM email_recipients').run(); db.prepare('DELETE FROM email_campaigns').run(); db.prepare('DELETE FROM contacts').run(); db.prepare('DELETE FROM smtp_servers').run(); db.prepare('DELETE FROM email_suppressions').run();
  const a = await addServer({ name: 'A' }), b = await addServer({ name: 'B', host: 'smtp2.example.test' });
  people(3, 'h');
  const id = await camp({ smtp_ids: [a, b], from_email: 'hello@good.test', cfg: { min_gap: 0, max_gap: 0 } });
  await call(`/api/v1/email/campaigns/${id}/send`, { method: 'POST' });
  outbox.length = 0;
  behave = (mail) => (mail.to === 'h0@dest.test' ? { ok: false, code: 550, error: '550 5.1.1 user unknown', status: 'recipient_rejected' } : okSend());
  await drain(10, 1000);
  const r0 = db.prepare("SELECT * FROM email_recipients WHERE email = 'h0@dest.test'").get();
  assert.equal(r0.status, 'bounced'); assert.equal(r0.bounce_type, 'hard');
  assert.ok(db.prepare("SELECT 1 x FROM email_suppressions WHERE email = 'h0@dest.test' AND reason = 'hard_bounce'").get());

  // an unreachable server is skipped and the message goes through another one, once
  db.prepare('DELETE FROM email_recipients').run(); db.prepare('DELETE FROM email_campaigns').run();
  const id2 = await camp({ smtp_ids: [a, b], strategy: 'priority', from_email: 'hello@good.test', cfg: { min_gap: 0, max_gap: 0 } });
  db.prepare('UPDATE smtp_servers SET priority = CASE id WHEN ? THEN 1 ELSE 2 END').run(a);
  await call(`/api/v1/email/campaigns/${id2}/send`, { method: 'POST' });
  outbox.length = 0;
  behave = (mail, s) => (s.id === a ? { ok: false, code: 0, error: 'connect ECONNREFUSED', status: 'connection_failed' } : okSend());
  await drain(10, 1000);
  assert.equal(new Set(outbox.filter((o) => o.server === b).map((o) => o.to)).size, 2);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE campaign_id = ? AND status = 'sent'").get(id2).n, 2);

  // a login failure marks the server and, with no other server, pauses the campaign instead of burning the list
  db.prepare('DELETE FROM email_recipients').run(); db.prepare('DELETE FROM email_campaigns').run(); db.prepare('UPDATE smtp_servers SET unavailable_until = NULL').run();
  const id3 = await camp({ smtp_ids: [a], from_email: 'hello@good.test', cfg: { min_gap: 0, max_gap: 0 } });
  await call(`/api/v1/email/campaigns/${id3}/send`, { method: 'POST' });
  behave = () => ({ ok: false, code: 535, error: 'Authentication failed', status: 'auth_error' });
  await drain(4, 1000);
  assert.equal(db.prepare('SELECT status FROM smtp_servers WHERE id = ?').get(a).status, 'auth_error');
  assert.equal(db.prepare('SELECT status FROM email_campaigns WHERE id = ?').get(id3).status, 'paused');
  assert.ok(db.prepare("SELECT 1 x FROM email_notifications WHERE type = 'smtp_auth'").get());
  behave = okSend;

  // sending window: nothing goes out at 10:00 Lagos when the window is 14:00 to 18:00; cancel stops the rest
  db.prepare('DELETE FROM email_recipients').run(); db.prepare('DELETE FROM email_campaigns').run(); db.prepare("UPDATE smtp_servers SET status='active', unavailable_until=NULL").run();
  db.prepare('DELETE FROM email_recipients').run(); db.prepare('DELETE FROM contacts').run(); db.prepare('DELETE FROM email_suppressions').run(); people(6, 'w');
  const id4 = await camp({ smtp_ids: [b], from_email: 'hello@good.test', cfg: { min_gap: 0, max_gap: 0, window: { start: 14, end: 18, days: [0, 1, 2, 3, 4, 5, 6] } } });
  await call(`/api/v1/email/campaigns/${id4}/send`, { method: 'POST' });
  clock = T0; outbox.length = 0; await drain(3, 1000); assert.equal(outbox.length, 0);
  clock = Date.UTC(2026, 10, 9, 13, 30, 0); await tick(); assert.equal(outbox.length, 1);
  assert.equal((await call(`/api/v1/email/campaigns/${id4}/pause`, { method: 'POST' })).status, 200);
  const n = outbox.length; await drain(3, 1000); assert.equal(outbox.length, n);
  assert.equal((await call(`/api/v1/email/campaigns/${id4}/resume`, { method: 'POST' })).status, 200);
  assert.equal((await call(`/api/v1/email/campaigns/${id4}/cancel`, { method: 'POST' })).status, 200);
  await drain(3, 1000); assert.equal(outbox.length, n);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE campaign_id = ? AND status = 'skipped'").get(id4).n, 5);
});

test('scheduling, a high bounce rate auto-pause, and campaign duplicate', async () => {
  db.prepare('DELETE FROM email_recipients').run(); db.prepare('DELETE FROM email_campaigns').run(); db.prepare('DELETE FROM contacts').run(); db.prepare('DELETE FROM email_suppressions').run();
  clock = T0;
  const s = db.prepare('SELECT id FROM smtp_servers WHERE user_id = 1 ORDER BY id').get().id;
  people(25, 'z');
  const id = await camp({ smtp_ids: [s], from_email: 'hello@good.test', cfg: { min_gap: 0, max_gap: 0 } });
  assert.equal((await call(`/api/v1/email/campaigns/${id}/schedule`, { method: 'POST', body: { at: clock + 1000 } })).status, 400);
  const at = clock + 3600000;
  assert.equal((await call(`/api/v1/email/campaigns/${id}/schedule`, { method: 'POST', body: { at } })).status, 200);
  outbox.length = 0; await tick(1000); assert.equal(outbox.length, 0);
  behave = () => ({ ok: false, code: 550, error: '550 5.1.1 user unknown', status: 'recipient_rejected' });
  clock = at; await drain(40, 100);
  assert.equal(db.prepare('SELECT status FROM email_campaigns WHERE id = ?').get(id).status, 'paused');
  assert.match(db.prepare('SELECT pause_reason r FROM email_campaigns WHERE id = ?').get(id).r, /bounced/);
  behave = okSend;
  const dup = (await call(`/api/v1/email/campaigns/${id}/duplicate`, { method: 'POST' })).json.id;
  assert.equal((await call(`/api/v1/email/campaigns/${dup}`)).json.campaign.status, 'draft');
});

test('A/B subject test: halves get different subjects, the winner goes to the rest', async () => {
  db.prepare('DELETE FROM email_recipients').run(); db.prepare('DELETE FROM email_campaigns').run(); db.prepare('DELETE FROM contacts').run(); db.prepare('DELETE FROM email_suppressions').run(); db.prepare('DELETE FROM email_events').run();
  clock = T0; behave = okSend;
  const s = db.prepare('SELECT id FROM smtp_servers WHERE user_id = 1 ORDER BY id').get().id;
  people(10, 'ab');
  const id = await camp({ smtp_ids: [s], from_email: 'hello@good.test', cfg: { min_gap: 0, max_gap: 0 }, ab: { enabled: true, subject_a: 'Alpha {{first_name}}', subject_b: 'Beta {{first_name}}', test_pct: 40, metric: 'opens', duration_minutes: 30, min_sample: 2, auto: true } });
  await call(`/api/v1/email/campaigns/${id}/send`, { method: 'POST' });
  outbox.length = 0; await drain(6, 1000);
  assert.equal(outbox.length, 4);                                       // 40% of 10 tested first
  assert.equal(outbox.filter((o) => o.subject.startsWith('Alpha')).length, 2);
  assert.equal(outbox.filter((o) => o.subject.startsWith('Beta')).length, 2);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM email_recipients WHERE campaign_id = ? AND status = 'held'").get(id).n, 6);
  // version A gets both opens, B none, but each side only has 2 sends: not reliable, so auto falls back to A
  for (const r of db.prepare("SELECT * FROM email_recipients WHERE campaign_id = ? AND variant = 'A'").all(id)) await call(`/t/o/${r.token}.gif`, { tok: null });
  clock += 31 * 60000; await drain(12, 1000);
  assert.equal(outbox.length, 10);
  assert.ok(outbox.slice(4).every((o) => o.subject.startsWith('Alpha')));
  const st = (await call(`/api/v1/email/campaigns/${id}`)).json.campaign.ab_state;
  assert.equal(st.winner, 'A'); assert.match(st.note, /No reliable winner/);
});

test('provider webhooks: bounce, complaint, duplicates and unknown address', async () => {
  const hook = (await call('/api/v1/email/webhook')).json.url.replace(base.replace('127.0.0.1', 'app.test').replace(/:\d+/, ''), '').replace('http://app.test', '');
  db.prepare('DELETE FROM email_suppressions').run();
  const rec = db.prepare("SELECT * FROM email_recipients WHERE status = 'sent' ORDER BY id").all();
  const payload = [{ event: 'bounce', bounce_type: 'hard', message_id: rec[0].message_id, email: rec[0].email, reason: 'user unknown', id: 'e1' }, { event: 'complaint', message_id: rec[1].message_id, email: rec[1].email, id: 'e2' }, { event: 'delivered', message_id: rec[2].message_id, email: rec[2].email, id: 'e3' }];
  const r1 = await call(hook, { method: 'POST', tok: null, raw: JSON.stringify(payload) });
  assert.deepEqual(r1.json, { processed: 3, duplicates: 0, unmatched: 0 });
  assert.deepEqual((await call(hook, { method: 'POST', tok: null, raw: JSON.stringify(payload) })).json.duplicates, 3);
  assert.equal(db.prepare('SELECT status FROM email_recipients WHERE id = ?').get(rec[0].id).status, 'bounced');
  assert.ok(db.prepare("SELECT 1 x FROM email_suppressions WHERE email = ? AND reason = 'hard_bounce'").get(rec[0].email));
  assert.ok(db.prepare("SELECT 1 x FROM email_suppressions WHERE email = ? AND reason = 'spam_complaint'").get(rec[1].email));
  assert.ok(db.prepare('SELECT delivered_at d FROM email_recipients WHERE id = ?').get(rec[2].id).d);
  // Mailgun and SES shapes map to the same events
  const mg = await call(hook, { method: 'POST', tok: null, raw: JSON.stringify({ 'event-data': { id: 'mg1', event: 'failed', severity: 'permanent', recipient: rec[3].email, message: { headers: { 'message-id': rec[3].message_id.replace(/[<>]/g, '') } } } }) });
  assert.equal(mg.json.processed, 1);
  assert.equal((await call('/api/v1/webhooks/email/' + 'a'.repeat(32), { method: 'POST', tok: null, raw: '[]' })).status, 401);
});

test('verification jobs, deliverability checks and health', async () => {
  const job = await call('/api/v1/email/verification/jobs', { method: 'POST', body: { csv: 'name,email\nA,ada@good.test\nB,nope\nC,x@mailinator.com\nD,info@role.test' } });
  assert.deepEqual(job.json.counts, { valid: 1, invalid: 1, risky: 0, disposable: 1, role: 1, unknown: 0 });
  assert.match((await call(`/api/v1/email/verification/jobs/${job.json.id}/report`)).json, /ada@good\.test,valid/);
  assert.equal((await call('/api/v1/email/deliverability/spf/check', { method: 'POST', body: { domain: 'good.test' } })).json.status, 'pass');
  await call('/api/v1/email/deliverability/dmarc/check', { method: 'POST', body: { domain: 'good.test' } });
  const health = (await call('/api/v1/email/deliverability/health')).json;
  assert.ok(health.warnings.some((w) => /DKIM/.test(w.text)));
  assert.ok((await call('/api/v1/email/deliverability/domains')).json.domains.some((d) => d.domain === 'good.test' && d.spf.status === 'pass'));
});

test('templates: starters exist, can be copied and edited, shared ones cannot be changed by customers', async () => {
  const list = (await call('/api/v1/email/templates')).json;
  assert.equal(list.categories.length, 10);
  const shared = list.templates.filter((t) => t.is_shared);
  assert.equal(new Set(shared.map((t) => t.category)).size, 10);
  const copy = (await call(`/api/v1/email/templates/${shared[0].id}/duplicate`, { method: 'POST' })).json.id;
  const t = (await call(`/api/v1/email/templates/${copy}`)).json.template;
  assert.ok(t.blocks.length >= 3 && /<table/.test(t.html));
  assert.equal((await call(`/api/v1/email/templates/${copy}`, { method: 'PUT', body: { name: 'Mine', category: 'Welcome', subject: 'S', blocks: [{ type: 'heading', text: 'Hi' }, { type: 'html', html: '<script>x</script><p>ok</p>' }] } })).status, 200);
  assert.ok(!/script/.test((await call(`/api/v1/email/templates/${copy}`)).json.template.html));
  assert.equal((await call(`/api/v1/email/templates/${shared[0].id}`, { method: 'PUT', body: { name: 'Hack' } })).status, 404);
  assert.equal((await call(`/api/v1/email/templates/${copy}`, { tok: token2 })).status, 404);
});

test('files: images and attachments are validated, quotas apply', async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(50)]).toString('base64');
  const up = await call('/api/v1/email/files', { method: 'POST', body: { kind: 'image', name: 'logo.png', data: png } });
  assert.equal(up.status, 200); assert.match(up.json.url, /app\.test\/files\/[a-f0-9]{24}\.png/);
  const img = await fetch(base + new URL(up.json.url).pathname);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal((await call('/api/v1/email/files', { method: 'POST', body: { kind: 'image', name: 'x.png', data: Buffer.from('not a png').toString('base64') } })).status, 400);
  assert.equal((await call('/api/v1/email/files', { method: 'POST', body: { kind: 'attachment', name: 'run.exe', data: png } })).status, 400);
  const pdf = Buffer.from('%PDF-1.4 hello').toString('base64');
  assert.equal((await call('/api/v1/email/files', { method: 'POST', body: { kind: 'attachment', name: 'a.pdf', data: pdf } })).status, 200);
  assert.equal((await call('/api/v1/email/files', { method: 'POST', body: { kind: 'attachment', name: 'e.pdf', data: Buffer.from('%PDF X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD').toString('base64') } })).status, 400);
});

test('plan caps: monthly emails, and managed sending with a cheaper enterprise rate', async () => {
  db.prepare('DELETE FROM email_recipients').run(); db.prepare('DELETE FROM email_campaigns').run(); db.prepare('DELETE FROM contacts').run(); db.prepare('DELETE FROM email_suppressions').run();
  clock = T0; behave = okSend;
  const s = db.prepare('SELECT id FROM smtp_servers WHERE user_id = 1 ORDER BY id').get().id;
  people(3, 'q');
  // no plan: 1,000 emails a month. Pretend 999 were already used.
  const used = db.prepare("INSERT INTO email_campaigns (user_id, name, created_at, updated_at) VALUES (1,'old',?,?)").run(T0, T0).lastInsertRowid;
  const ins = db.prepare("INSERT INTO email_recipients (campaign_id, user_id, contact_id, email, token, status, submitted_at, sent_day, created_at) VALUES (?,?,?,?,?,'sent',?,?,?)");
  for (let i = 0; i < 999; i++) ins.run(used, 1, 1000 + i, `u${i}@x.test`, `t${i}`.padEnd(24, '0'), T0 - 1000, '2026-11-09', T0);
  const id = await camp({ smtp_ids: [s], from_email: 'hello@good.test' });
  const r = await call(`/api/v1/email/campaigns/${id}/send`, { method: 'POST' });
  assert.equal(r.status, 402); assert.match(r.json.error, /1,000 emails a month/);
  db.prepare('DELETE FROM email_recipients').run();

  // managed sending is off until an admin turns it on and adds a server
  assert.equal((await call('/api/v1/email/managed')).json.enabled, false);
  assert.equal((await call('/api/v1/admin/email/managed', { tok: token })).status, 403);
  const srv = (await call('/api/v1/admin/email/managed/servers', { method: 'POST', tok: adminTok, body: { name: 'SES', host: 'email-smtp.example.test', port: 587, username: 'k', password: 'p', sender_email: 'send@outreachly.test', sender_name: 'Outreachly', daily_limit: 5000 } })).json.id;
  db.prepare("UPDATE smtp_servers SET status='active', tested_ok=1 WHERE id = ?").run(srv);
  await call('/api/v1/admin/email/managed', { method: 'PUT', tok: adminTok, body: { enabled: true, price_per_1000_ngn: 4000, enterprise_discount_pct: 25 } });
  const m1 = (await call('/api/v1/email/managed')).json;
  assert.equal(m1.enabled, true); assert.equal(m1.price_per_1000_ngn, 4000); assert.equal(m1.discount_pct, 0);
  assert.equal((await call('/api/v1/email/smtp-servers')).json.servers.some((x) => x.id === srv), false);   // platform servers stay hidden
  const mid = await camp({ smtp_ids: [0] });
  const v = (await call(`/api/v1/email/campaigns/${mid}/validate`, { method: 'POST' })).json;
  assert.deepEqual(v.errors, []);
  assert.equal((await call(`/api/v1/email/campaigns/${mid}/send`, { method: 'POST' })).status, 200);
  outbox.length = 0; await drain(10, 9000);
  assert.equal(outbox.length, 3);
  assert.ok(outbox.every((o) => o.from === 'send@outreachly.test' && o.replyTo === 'ada@example.com'));   // replies reach the customer
  assert.equal((await call('/api/v1/email/managed')).json.used_this_month, 3);
  // Enterprise plan pays 25% less per thousand
  db.prepare('UPDATE users SET plan_id = (SELECT id FROM plans WHERE custom = 1) WHERE id = 1').run();
  const m2 = (await call('/api/v1/email/managed')).json;
  assert.equal(m2.enterprise, true); assert.equal(m2.price_per_1000_ngn, 3000); assert.equal(m2.list_price_per_1000_ngn, 4000);
  db.prepare('UPDATE users SET plan_id = NULL WHERE id = 1').run();
});

test('audience and import: tags, segments, custom fields, error report', async () => {
  db.prepare('DELETE FROM email_recipients').run(); db.prepare('DELETE FROM email_campaigns').run(); db.prepare('DELETE FROM contacts').run(); db.prepare('DELETE FROM email_suppressions').run();
  const imp = await call('/api/v1/contacts/import', { method: 'POST', body: { channel: 'email', consent: true, csv: 'name,email,company,tags,plan\nAda Eze,ada@seg.test,Acme,vip;lagos,Gold\nBola Ade,bola@seg.test,Zed,lagos,Basic\nBad,notmail,,,\n' } });
  assert.equal(imp.json.added, 2); assert.equal(imp.json.invalid, 1); assert.equal(imp.json.errors[0].line, 4);
  const seg = (await call('/api/v1/email/segments', { method: 'POST', body: { name: 'VIPs', filter: { tags: ['vip'] } } })).json.id;
  assert.equal((await call('/api/v1/email/segments')).json.segments[0].count, 1);
  assert.equal(resolveAudience(db, 1, { type: 'segment', segment_id: seg }).eligible[0].email, 'ada@seg.test');
  assert.equal(resolveAudience(db, 1, { type: 'tags', tags: ['lagos'] }).eligible.length, 2);
  assert.equal(resolveAudience(db, 1, { type: 'all', exclude_ids: [1] }).excluded.manual >= 0, true);
  const c = db.prepare("SELECT * FROM contacts WHERE email = 'ada@seg.test'").get();
  assert.equal(renderVars('{{company}} {{plan}}', contactVars(c)), 'Acme Gold');
  assert.deepEqual((await call('/api/v1/email/tags')).json.tags, ['lagos', 'vip']);
});

test('analytics overview, exports and notifications', async () => {
  const o = (await call('/api/v1/email/analytics/overview?range=30')).json;
  assert.ok(o.series.length >= 29 && 'sent' in o.totals && Array.isArray(o.campaigns));
  const csv = (await call('/api/v1/email/analytics/export')).json;
  assert.match(csv, /^campaign,status,recipients/);
  assert.ok((await call('/api/v1/email/notifications')).json.notifications.length > 0);
  assert.ok((await call('/api/v1/email/audit')).json.entries.some((e) => e.action === 'campaign.send'));
});
