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
  const env2 = { GOOGLE_CLIENT_ID: 'outreachly-test.apps.googleusercontent.com' };
  server = http.createServer(createApp({ db, providers: { whatsapp: p, email: p }, env: env2, secret: 'test-secret', now: () => clock, verifyIdToken: (t) => verifyGoogleIdToken(t, { clientId: env2.GOOGLE_CLIENT_ID, getKey: async () => pem, now: clock }) }));
  await new Promise((r) => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
  token = (await call('/api/v1/auth/dev-login', { method: 'POST', tok: null, body: { email: 'ada@example.com', name: 'Ada' } })).json.token;
  const idToken = mkToken({ aud: 'outreachly-test.apps.googleusercontent.com', iss: 'https://accounts.google.com', sub: 'admin1', email: 'admin@outreachly.test', email_verified: true, name: 'Admin', iat: Math.floor(clock / 1000) - 5, exp: Math.floor(clock / 1000) + 3600 });
  adminTok = (await call('/api/v1/auth/google', { method: 'POST', tok: null, body: { idToken } })).json.token;
  await call('/api/v1/contacts', { method: 'POST', body: { name: 'Folake', phone: '08031234567', opted_in: true } });
  await call('/api/v1/groups', { method: 'POST', body: { name: 'VIP' } });
});
after(() => server.close());

test('only an admin can delete a customer account', async () => {
  const r = await call('/api/v1/admin/customers/1', { method: 'DELETE', tok: token });
  assert.equal(r.status, 403);
});

test('deleting an unknown customer id 404s', async () => {
  const r = await call('/api/v1/admin/customers/999', { method: 'DELETE', tok: adminTok });
  assert.equal(r.status, 404);
});

test('an admin cannot delete an administrator through this route', async () => {
  const admins = await call('/api/v1/admin/overview', { tok: adminTok });
  // The admin itself has no customer row (admins are excluded from the overview list), so look it up directly.
  const row = db.prepare('SELECT id FROM users WHERE email = ?').get('admin@outreachly.test');
  const r = await call('/api/v1/admin/customers/' + row.id, { method: 'DELETE', tok: adminTok });
  assert.equal(r.status, 409);
});

test('admin deletes a customer account and their data is gone', async () => {
  const before = await call('/api/v1/admin/overview', { tok: adminTok });
  const cust = before.json.customers.find((c) => c.email === 'ada@example.com');
  assert.ok(cust);
  assert.equal(cust.contacts, 1);

  const del = await call('/api/v1/admin/customers/' + cust.id, { method: 'DELETE', tok: adminTok });
  assert.equal(del.status, 200);

  const after = await call('/api/v1/admin/overview', { tok: adminTok });
  assert.ok(!after.json.customers.some((c) => c.email === 'ada@example.com'));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM contacts WHERE user_id = ?').get(cust.id).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM groups WHERE user_id = ?').get(cust.id).n, 0);
  assert.equal(db.prepare('SELECT 1 x FROM users WHERE id = ?').get(cust.id), undefined);
});
