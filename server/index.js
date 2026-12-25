import http from 'node:http';
import { openDb, seedAdmins, seedPlans } from './db.js';
import { createApp } from './app.js';
import { providersFromEnv } from './providers.js';
import { tick } from './worker.js';
import { getSettings } from './db.js';
import { emailTick } from './email/engine.js';
import { seedTemplates } from './email/routes-extra.js';
import { smtpSend } from './smtp.js';
import { makeVault } from './email/schema.js';

process.env.BASE_URL ||= `http://localhost:${process.env.PORT || 3000}`;
const db = openDb(process.env.DB_FILE || 'outreachly.db');
seedTemplates(db);
seedPlans(db);
seedAdmins(db, (process.env.ADMIN_EMAILS || 'ayobola.adedayo@gmail.com').split(','));
const providers = providersFromEnv();
const baseUrl = process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`;
const handle = createApp({ db, providers });
const server = http.createServer(handle);
const port = Number(process.env.PORT || 3000);
server.listen(port, () => console.log(`Outreachly running at ${baseUrl}  (WhatsApp: ${providers.whatsapp.name}, email: ${providers.email.name})`));

let busy = false;
setInterval(async () => {
  if (busy) return; busy = true;
  try { await tick(db, { providers, settingsFor: (id) => getSettings(db, id), baseUrl }); }
  catch (e) { console.error('worker error', e); } finally { busy = false; }
}, 15000);

const vault = makeVault(db);
let ebusy = false;
setInterval(async () => {
  if (ebusy) return; ebusy = true;
  try { await emailTick(db, { baseUrl, vault, send: (s, pass, mail) => smtpSend({ host: s.host, port: s.port, encryption: s.encryption, auth: s.auth, user: s.username, pass, ...mail }) }); }
  catch (e) { console.error('email worker error', e); } finally { ebusy = false; }
}, 2000);

// Retention: remove old tracking events and finished verification results to keep the database small.
setInterval(() => {
  try {
    const cut = Date.now() - 180 * 86400000;
    db.prepare('DELETE FROM email_events WHERE at < ?').run(cut);
    db.prepare('UPDATE verify_jobs SET results = ? WHERE created_at < ?').run('[]', Date.now() - 30 * 86400000);
  } catch (e) { console.error('cleanup error', e); }
}, 6 * 3600 * 1000);
