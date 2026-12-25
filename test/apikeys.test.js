import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { openDb, seedAdmins, seedPlans } from '../server/db.js';
import { createApp } from '../server/app.js';
import { verifyGoogleIdToken } from '../server/google-auth.js';
import { mockProvider } from '../server/providers.js';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = publicKey.export({ type: 'spki', format: 'pem' });
const mkToken = (claims) => {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${h}.${p}.${createSign('RSA-SHA256').update(h + '.' + p).sign(privateKey, 'base64url')}`;
};

let server, base, token, adminTok, db, clock = Date.UTC(2026, 10, 9, 9, 0, 0);
const env = { ALLOW_PRIVATE_SMTP: '1' };
const resolver = {
  txt: async () => { throw Object.assign(new Error('x'), { code: 'ENODATA' }); },
  mx: async (n) => (n === 'smtp.example.test' ? [{ exchange: 'smtp.example.test', priority: 1 }] : (() => { throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }); })()),
  a: async () => { throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }); },
};
const call = async (path, { method = 'GET', body, tok = token, headers = {} } = {}) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json };
};

before(async () => {
  db = openDb();
  seedPlans(db);
  seedAdmins(db, ['admin@outreachly.test']);
  const p = mockProvider();
  const emailSend = async () => ({ ok: true, id: 'q1', messageId: '<m@t>' });
  const env2 = { ...env, GOOGLE_CLIENT_ID: 'outreachly-test.apps.googleusercontent.com' };
  server = http.createServer(createApp({ db, providers: { whatsapp: p, email: p }, env: env2, secret: 'test-secret', now: () => clock, resolver, emailSend, verifyIdToken: (t) => verifyGoogleIdToken(t, { clientId: env2.GOOGLE_CLIENT_ID, getKey: async () => pem, now: clock }) }));
  await new Promise((r) => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
  token = (await call('/api/v1/auth/dev-login', { method: 'POST', tok: null, body: { email: 'ada@example.com', name: 'Ada' } })).json.token;
  const idToken = mkToken({ aud: 'outreachly-test.apps.googleusercontent.com', iss: 'https://accounts.google.com', sub: 'admin1', email: 'admin@outreachly.test', email_verified: true, name: 'Admin', iat: Math.floor(clock / 1000) - 5, exp: Math.floor(clock / 1000) + 3600 });
  adminTok = (await call('/api/v1/auth/google', { method: 'POST', tok: null, body: { idToken } })).json.token;
  // Give Ada's account an active SMTP server to send through.
  const r = await call('/api/v1/email/smtp-servers', { method: 'POST', body: { name: 'S', host: 'smtp.example.test', port: 587, username: 'u', password: 'secret-pass', sender_email: 'hello@ada.test', sender_name: 'Ada', daily_limit: 1000 } });
  db.prepare("UPDATE smtp_servers SET status='active', tested_ok=1 WHERE id = ?").run(r.json.id);
});
after(() => server.close());

test('only an admin can issue a developer API key', async () => {
  const r = await call('/api/v1/admin/api-keys', { method: 'POST', tok: token, body: { label: 'x', email: 'ada@example.com' } });
  assert.equal(r.status, 403);
});

test('an API key must belong to an existing customer account', async () => {
  const r = await call('/api/v1/admin/api-keys', { method: 'POST', tok: adminTok, body: { label: 'x', email: 'nobody@example.com' } });
  assert.equal(r.status, 400);
});

test('admin issues a key, it is shown once, and it authenticates a public send', async () => {
  const issue = await call('/api/v1/admin/api-keys', { method: 'POST', tok: adminTok, body: { label: 'OneForm integration', email: 'ada@example.com' } });
  assert.equal(issue.status, 200);
  assert.ok(issue.json.key.startsWith('out_live_'));
  const list = await call('/api/v1/admin/api-keys', { tok: adminTok });
  assert.equal(list.json.keys.length, 1);
  assert.equal(list.json.keys[0].customer_email, 'ada@example.com');

  const send = await call('/api/v1/public/email/send', { method: 'POST', tok: null, headers: { 'x-api-key': issue.json.key }, body: { to: 'buyer@example.com', subject: 'Order confirmed', text: 'Thanks for your order.' } });
  assert.equal(send.status, 200);
  assert.equal(send.json.results[0].ok, true);
});

test('a revoked or wrong API key is rejected', async () => {
  const issue = await call('/api/v1/admin/api-keys', { method: 'POST', tok: adminTok, body: { label: 'temp', email: 'ada@example.com' } });
  const wrong = await call('/api/v1/public/email/send', { method: 'POST', tok: null, headers: { 'x-api-key': 'out_live_not_a_real_key' }, body: { to: 'x@example.com', subject: 'S', text: 'T' } });
  assert.equal(wrong.status, 401);
  await call('/api/v1/admin/api-keys/' + issue.json.id, { method: 'DELETE', tok: adminTok });
  const revoked = await call('/api/v1/public/email/send', { method: 'POST', tok: null, headers: { 'x-api-key': issue.json.key }, body: { to: 'x@example.com', subject: 'S', text: 'T' } });
  assert.equal(revoked.status, 401);
});

test('a public send without a to/subject/content is rejected with a clear message', async () => {
  const issue = await call('/api/v1/admin/api-keys', { method: 'POST', tok: adminTok, body: { label: 'v', email: 'ada@example.com' } });
  const noTo = await call('/api/v1/public/email/send', { method: 'POST', tok: null, headers: { 'x-api-key': issue.json.key }, body: { subject: 'S', text: 'T' } });
  assert.equal(noTo.status, 400);
  const noContent = await call('/api/v1/public/email/send', { method: 'POST', tok: null, headers: { 'x-api-key': issue.json.key }, body: { to: 'x@example.com', subject: 'S' } });
  assert.equal(noContent.status, 400);
});
