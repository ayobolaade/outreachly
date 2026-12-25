import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, getSettings } from '../server/db.js';
import { tick } from '../server/worker.js';
import { mockProvider } from '../server/providers.js';

// 10:00 in Lagos (UTC+1) on a fixed day
const T0 = Date.UTC(2026, 10, 9, 9, 0, 0);
const MIN = 60000;

function setup({ contacts = 20, channel = 'whatsapp', provider } = {}) {
  const db = openDb();
  db.prepare("INSERT INTO users (id,email,name,role,created_at) VALUES (1,'a@x.com','A','admin',?)").run(T0);
  const ins = db.prepare("INSERT INTO contacts (user_id,name,phone,email,opted_in,unsub_token,created_at) VALUES (1,?,?,?,1,?,?)");
  for (let i = 0; i < contacts; i++) ins.run(`C${i}`, `23480300000${String(i).padStart(2, '0')}`, `c${i}@x.com`, `tok${String(i).padStart(29, '0')}`, T0);
  db.prepare("INSERT INTO campaigns (id,user_id,name,channel,subject,body,status,created_at) VALUES (1,1,'T',?,?,'Hi {{name}}','running',?)").run(channel, channel === 'email' ? 'S' : null, T0);
  const m = db.prepare("INSERT INTO messages (campaign_id,contact_id,user_id,channel,created_at) VALUES (1,?,1,?,?)");
  for (let i = 1; i <= contacts; i++) m.run(i, channel, T0);
  const p = provider ?? mockProvider();
  const deps = (now) => ({ now, rng: () => 0, providers: { whatsapp: p, email: p }, settingsFor: (id) => getSettings(db, id), baseUrl: 'http://x' });
  return { db, p, deps };
}

test('sends one message, then waits for the gap', async () => {
  const { db, p, deps } = setup();
  assert.equal(await tick(db, deps(T0)), 1);
  assert.equal(await tick(db, deps(T0 + 30_000)), 0);          // inside the 60s minimum gap
  assert.equal(await tick(db, deps(T0 + 61_000)), 1);
  assert.equal(p.log.length, 2);
  assert.equal(p.log[0].body, 'Hi C0');                          // personalised
});

test('pauses for a batch break after the batch size', async () => {
  const { db, deps } = setup();
  let t = T0, sent = 0;
  for (let i = 0; i < 5; i++) { sent += await tick(db, deps(t)); t += 61_000; }
  assert.equal(sent, 5);
  assert.equal(await tick(db, deps(t)), 0);                      // batch pause (15 min minimum)
  assert.equal(await tick(db, deps(t + 12 * MIN)), 0);
  assert.equal(await tick(db, deps(t + 16 * MIN)), 1);
});

test('stops at the daily cap and resumes the next day', async () => {
  const { db, deps } = setup({ contacts: 30 });
  let t = T0, sent = 0;
  for (let i = 0; i < 40; i++) { sent += await tick(db, deps(t)); t += 20 * MIN; if (t > T0 + 8 * 60 * MIN) break; }
  assert.equal(sent, 10);                                         // day 0 cap is 10 (ramp), well under the 20 warm-up cap
  assert.equal(await tick(db, deps(T0 + 24 * 60 * MIN)), 1);      // next day, 10:00 local
});

test('does not send outside the sending window', async () => {
  const { db, deps } = setup();
  assert.equal(await tick(db, deps(Date.UTC(2026, 10, 9, 20, 0, 0))), 0);   // 21:00 Lagos
  assert.equal(await tick(db, deps(Date.UTC(2026, 10, 9, 5, 0, 0))), 0);    // 06:00 Lagos
});

test('skips contacts who opted out after launch', async () => {
  const { db, p, deps } = setup({ contacts: 3 });
  db.prepare('UPDATE contacts SET opted_out_at = ? WHERE id = 1').run(T0);
  await tick(db, deps(T0));                                       // marks contact 1 skipped
  await tick(db, deps(T0));                                       // sends to contact 2
  assert.equal(p.log.length, 1);
  assert.equal(p.log[0].body, 'Hi C1');
  assert.equal(db.prepare("SELECT status FROM messages WHERE contact_id = 1").get().status, 'skipped');
});

test('auto-pauses a campaign when failures exceed the threshold', async () => {
  const failing = { name: 'f', async send() { return { ok: false, error: 'bad number' }; } };
  const { db, deps } = setup({ contacts: 30, provider: failing });
  db.prepare("UPDATE user_settings SET json = json").run();
  db.prepare('INSERT INTO user_settings (user_id, json) VALUES (1, ?)').run(JSON.stringify({ minSample: 5, batchSize: 10, gapSec: [45, 45], hours: [0, 24], warmDaily: 30, rampPerDay: 50 }));
  let t = T0;
  for (let i = 0; i < 8; i++) { await tick(db, deps(t)); t += 50_000; }
  const c = db.prepare('SELECT status, pause_reason FROM campaigns WHERE id = 1').get();
  assert.equal(c.status, 'paused');
  assert.match(c.pause_reason, /failed/);
});
