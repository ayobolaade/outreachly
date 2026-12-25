import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDb, seedAdmins, seedPlans } from '../server/db.js';
import { createApp } from '../server/app.js';
import { mockProvider } from '../server/providers.js';

// Before Google sign-in is configured (no FIREBASE_CONFIG_JSON), a fresh deployment has no way for
// an administrator to sign in at all, so dev-login must work for admin emails too. The moment
// FIREBASE_CONFIG_JSON is set, that door closes automatically (covered in test/api.test.js).
let server, base, db;
const call = async (path, { method = 'GET', body, tok = null } = {}) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json };
};

before(async () => {
  db = openDb();
  seedPlans(db);
  seedAdmins(db, ['founder@outreachly.test']);
  const p = mockProvider();
  server = http.createServer(createApp({ db, providers: { whatsapp: p, email: p }, env: {}, secret: 'test-secret' }));
  await new Promise((r) => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => server.close());

test('config reports dev_login available when Google is not configured, even in production', async () => {
  const r = await call('/api/v1/config');
  assert.equal(r.json.google, null);
});

test('an admin email can use dev-login while Google sign-in is not yet configured', async () => {
  const r = await call('/api/v1/auth/dev-login', { method: 'POST', body: { email: 'founder@outreachly.test', name: 'Founder' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.role, 'admin');
});
