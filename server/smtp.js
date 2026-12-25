import net from 'node:net';
import tls from 'node:tls';
import dns from 'node:dns/promises';
import { randomBytes } from 'node:crypto';

const clean = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();
const b64 = (s) => Buffer.from(s).toString('base64');
const wrap76 = (s) => s.replace(/.{1,76}/g, '$&\r\n').trimEnd();
const encWord = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const addr = (name, email) => (name ? `${encWord(clean(name).replace(/"/g, ''))} <${clean(email)}>` : clean(email));

/** Build a MIME message: text, text+html, optionally with attachments. Header values are stripped of CR/LF. */
export function buildMime({ from, fromName, to, subject, text, html, replyTo, headers = {}, attachments = [], messageId, domain }) {
  const id = messageId ?? `<${randomBytes(12).toString('hex')}@${domain || (clean(from).split('@')[1] || 'outreachly.local')}>`;
  const h = [`From: ${addr(fromName, from)}`, `To: ${clean(to)}`, `Subject: ${encWord(clean(subject))}`, `Message-ID: ${id}`, `Date: ${new Date().toUTCString()}`, 'MIME-Version: 1.0'];
  if (replyTo) h.push(`Reply-To: ${clean(replyTo)}`);
  for (const [k, v] of Object.entries(headers)) if (/^[A-Za-z0-9-]+$/.test(k)) h.push(`${k}: ${clean(v)}`);
  const b = () => randomBytes(10).toString('hex');
  const textPart = (t) => `Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64(t ?? ''))}`;
  const htmlPart = (t) => `Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64(t))}`;
  let body;
  const alt = html != null ? (() => { const x = b(); return { type: `multipart/alternative; boundary="${x}"`, body: `--${x}\r\n${textPart(text)}\r\n--${x}\r\n${htmlPart(html)}\r\n--${x}--` }; })() : null;
  if (attachments.length) {
    const x = b();
    const first = alt ? `Content-Type: ${alt.type}\r\n\r\n${alt.body}` : textPart(text);
    const parts = attachments.map((a) => `--${x}\r\nContent-Type: ${clean(a.type || 'application/octet-stream')}; name="${clean(a.name).replace(/"/g, '')}"\r\nContent-Disposition: attachment; filename="${clean(a.name).replace(/"/g, '')}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(Buffer.from(a.data).toString('base64'))}`);
    h.push(`Content-Type: multipart/mixed; boundary="${x}"`);
    body = `--${x}\r\n${first}\r\n${parts.join('\r\n')}\r\n--${x}--`;
  } else if (alt) { h.push(`Content-Type: ${alt.type}`); body = alt.body; }
  else { h.push('Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64'); body = wrap76(b64(text ?? '')); }
  return { id, raw: h.join('\r\n') + '\r\n\r\n' + body };
}

/** Map an SMTP reply or error text to a bounce class (PRD section 17.3). */
export function classifyBounce(code, text = '') {
  const t = String(text).toLowerCase();
  const c = Number(code) || 0;
  let type = c >= 500 ? 'hard' : 'soft', reason = 'Unknown';
  if (/(user unknown|no such user|mailbox not found|unknown user|recipient.*(rejected|invalid)|invalid recipient|does not exist|550 5\.1\.1|5\.1\.1)/.test(t)) { reason = 'Invalid recipient'; type = 'hard'; }
  else if (/(domain.*(not found|does not exist)|host not found|no mx|5\.1\.2)/.test(t)) { reason = 'Domain does not exist'; type = 'hard'; }
  else if (/(mailbox full|over quota|quota exceeded|5\.2\.2|4\.2\.2)/.test(t)) { reason = 'Mailbox full'; type = 'soft'; }
  else if (/(mailbox unavailable|mailbox disabled|5\.2\.1)/.test(t)) { reason = 'Mailbox unavailable'; }
  else if (/(auth|credentials|535|5\.7\.8|username and password)/.test(t)) { reason = 'Authentication failure'; type = 'soft'; }
  else if (/(rate limit|too many|throttl|4\.7\.|421|450 4\.2\.1|exceeded.*(limit|rate))/.test(t) || c === 421) { reason = 'Provider rate limit'; type = 'soft'; }
  else if (/(spam|blocked|rejected|policy|blacklist|denied|5\.7\.1|554)/.test(t)) { reason = 'Message rejected'; type = c >= 500 ? 'hard' : 'soft'; }
  else if (c >= 400 && c < 500) { reason = 'Temporary server error'; type = 'soft'; }
  return { type, reason };
}

function connect({ host, port, encryption, timeoutMs = 20000 }) {
  return new Promise((resolve, reject) => {
    const implicit = encryption === 'tls' || (encryption === undefined && port === 465);
    const sock = implicit ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    const t = setTimeout(() => { sock.destroy(); reject(Object.assign(new Error('Connection timed out'), { kind: 'timeout' })); }, timeoutMs);
    sock.once(implicit ? 'secureConnect' : 'connect', () => { clearTimeout(t); resolve({ sock, implicit }); });
    sock.once('error', (e) => { clearTimeout(t); reject(Object.assign(e, { kind: implicit && /cert|TLS|SSL|handshake|protocol/i.test(e.message) ? 'tls' : 'connect' })); });
  });
}

/** An SMTP session: connect, EHLO, STARTTLS if configured, AUTH. Returns a command runner and a close function. */
async function openSession(cfg, steps) {
  const { host, port = 587, user, pass, timeoutMs = 20000, auth = user ? 'plain' : 'none' } = cfg;
  const enc = cfg.encryption ?? (port === 465 ? 'tls' : 'starttls');
  const step = (name, ok, detail = '') => steps?.push({ step: name, ok, detail });
  let { sock } = await connect({ host, port, encryption: enc, timeoutMs }).catch((e) => { step(e.kind === 'tls' ? 'TLS negotiation' : 'SMTP connection', false, e.message); throw Object.assign(e, { status: e.kind === 'tls' ? 'tls_error' : e.kind === 'timeout' ? 'timeout' : 'connection_failed' }); });
  step('SMTP connection', true, `${host}:${port}`);
  let buf = '', waiter = null, dead = null;
  const pump = () => {
    const lines = buf.split('\r\n');
    if (lines.length < 2) return;
    const complete = lines.slice(0, -1);
    const last = complete[complete.length - 1];
    if (/^\d{3} /.test(last) && waiter) { const w = waiter; waiter = null; buf = lines[lines.length - 1]; w({ code: Number(last.slice(0, 3)), text: complete.join('\n') }); }
  };
  const bind = (s) => { sock = s; s.on('data', (d) => { buf += d.toString('utf8'); pump(); }); s.on('error', (e) => { dead = e; if (waiter) { const w = waiter; waiter = null; w({ code: 0, text: e.message }); } }); };
  bind(sock);
  const read = () => new Promise((resolve, reject) => {
    if (dead) return reject(dead);
    const t = setTimeout(() => { waiter = null; reject(Object.assign(new Error('SMTP timed out'), { status: 'timeout' })); }, timeoutMs);
    waiter = (r) => { clearTimeout(t); resolve(r); }; pump();
  });
  const cmd = (line) => { sock.write(line + '\r\n'); return read(); };
  const fail = (r, status) => { throw Object.assign(new Error(clean(r.text)), { code: r.code, status }); };
  try {
    let r = await read(); if (r.code !== 220) fail(r, 'provider_unavailable');
    r = await cmd('EHLO outreachly'); if (r.code !== 250) fail(r, 'provider_unavailable');
    let secure = enc === 'tls';
    if (enc === 'starttls') {
      if (!/STARTTLS/i.test(r.text)) { step('TLS negotiation', false, 'Server does not offer STARTTLS'); throw Object.assign(new Error('Server does not offer STARTTLS'), { status: 'tls_error' }); }
      r = await cmd('STARTTLS'); if (r.code !== 220) fail(r, 'tls_error');
      sock.removeAllListeners('data'); sock.removeAllListeners('error'); const plain = sock; buf = '';
      await new Promise((res, rej) => { const s = tls.connect({ socket: plain, servername: host }, () => { bind(s); res(); }); s.once('error', (e) => rej(Object.assign(e, { status: 'tls_error' }))); }).catch((e) => { step('TLS negotiation', false, e.message); throw e; });
      secure = true;
      r = await cmd('EHLO outreachly');
    }
    step('TLS negotiation', true, secure ? 'Encrypted connection' : 'No encryption (not recommended)');
    if (auth !== 'none' && user) {
      r = auth === 'login'
        ? (await cmd('AUTH LOGIN'), await cmd(b64(user)), await cmd(b64(pass ?? '')))
        : await cmd('AUTH PLAIN ' + b64(`\0${user}\0${pass ?? ''}`));
      if (r.code !== 235) { step('Authentication', false, clean(r.text)); throw Object.assign(new Error('Authentication failed: ' + clean(r.text)), { code: r.code, status: 'auth_error' }); }
      step('Authentication', true, 'Credentials accepted');
    } else step('Authentication', true, 'No login required');
  } catch (e) { try { sock.destroy(); } catch { /* closed */ } throw e; }
  return { cmd, fail, close: async () => { try { await cmd('QUIT'); } catch { /* closing */ } try { sock.destroy(); } catch { /* closed */ } } };
}

/** Send one message. Returns {ok, id, code, error, status}. Never throws. */
export async function smtpSend(cfg) {
  const { from, to, subject, text, html, fromName, replyTo, headers, attachments, messageId } = cfg;
  let s;
  try {
    s = await openSession(cfg);
    let r = await s.cmd(`MAIL FROM:<${clean(from)}>`); if (r.code !== 250) s.fail(r, 'sender_rejected');
    r = await s.cmd(`RCPT TO:<${clean(to)}>`); if (r.code !== 250 && r.code !== 251) s.fail({ ...r, text: 'Recipient refused: ' + r.text }, 'recipient_rejected');
    r = await s.cmd('DATA'); if (r.code !== 354) s.fail(r, 'provider_unavailable');
    const m = buildMime({ from, fromName, to, subject: subject ?? '(no subject)', text, html, replyTo, headers, attachments, messageId });
    const body = m.raw.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
    r = await s.cmd(body + '\r\n.'); if (r.code !== 250) s.fail(r, 'rejected');
    await s.close();
    return { ok: true, id: (r.text.match(/[\w.-]{6,}$/) ?? [''])[0], messageId: m.id };
  } catch (e) {
    try { await s?.close(); } catch { /* ignore */ }
    return { ok: false, error: String(e.message).slice(0, 300), code: e.code ?? 0, status: e.status ?? 'error' };
  }
}

/** Connection test per PRD 6.3: DNS, connect, TLS, auth, sender, optional test message. */
export async function smtpTest(cfg, { testTo } = {}) {
  const steps = [];
  const out = (status, extra = {}) => ({ status, ok: status === 'connected', steps, ...extra });
  try { const a = await dns.lookup(cfg.host); steps.push({ step: 'DNS resolution', ok: true, detail: a.address }); }
  catch (e) { steps.push({ step: 'DNS resolution', ok: false, detail: e.code ?? e.message }); return out('invalid_host', { error: 'The host name could not be found.' }); }
  let s;
  try {
    s = await openSession(cfg, steps);
    const r = await s.cmd(`MAIL FROM:<${clean(cfg.from)}>`);
    if (r.code !== 250) { steps.push({ step: 'Sender accepted', ok: false, detail: clean(r.text) }); await s.close(); return out('sender_rejected', { error: clean(r.text) }); }
    steps.push({ step: 'Sender accepted', ok: true, detail: cfg.from });
    await s.cmd('RSET');
    await s.close();
  } catch (e) {
    try { await s?.close(); } catch { /* ignore */ }
    return out(e.status ?? 'connection_failed', { error: String(e.message).slice(0, 300) });
  }
  if (testTo) {
    const r = await smtpSend({ ...cfg, to: testTo, subject: 'Outreachly SMTP test', text: 'This is a test message from Outreachly. Your SMTP server is connected.' });
    steps.push({ step: 'Test message', ok: r.ok, detail: r.ok ? `Sent to ${testTo}` : r.error });
    if (!r.ok) return out(r.status === 'rejected' || r.status === 'recipient_rejected' ? 'sending_restricted' : r.status, { error: r.error });
  }
  return out('connected');
}

export function smtpProvider(cfg) {
  return { name: 'smtp:' + cfg.host, send: async ({ to, subject, body }) => smtpSend({ ...cfg, to, subject: subject ?? '(no subject)', text: body }) };
}
