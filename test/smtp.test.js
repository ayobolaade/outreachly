import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { smtpSend } from '../server/smtp.js';

// A tiny fake SMTP server that records what it receives.
function fake({ rejectRcpt = false } = {}) {
  const got = { lines: [], data: '' };
  const server = net.createServer((s) => {
    let inData = false, buf = '';
    s.write('220 fake ESMTP\r\n');
    s.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (inData) { if (line === '.') { inData = false; s.write('250 queued as ABC123XYZ\r\n'); } else got.data += line + '\n'; continue; }
        got.lines.push(line);
        if (/^EHLO/.test(line)) s.write('250-fake\r\n250 AUTH PLAIN\r\n');
        else if (/^AUTH PLAIN/.test(line)) s.write('235 ok\r\n');
        else if (/^MAIL/.test(line)) s.write('250 ok\r\n');
        else if (/^RCPT/.test(line)) s.write(rejectRcpt ? '550 no such user\r\n' : '250 ok\r\n');
        else if (line === 'DATA') { inData = true; s.write('354 go\r\n'); }
        else if (line === 'QUIT') { s.write('221 bye\r\n'); s.end(); }
      }
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, got, port: server.address().port })));
}

test('smtp: sends a plain-text message with login and dot-stuffing', async () => {
  const f = await fake();
  const r = await smtpSend({ encryption: 'none', host: '127.0.0.1', port: f.port, user: 'u', pass: 'p', from: 'keys@outreachly.test', to: 'ada@example.com', subject: 'Your key', text: 'Line one\n.starts with a dot' });
  f.server.close();
  assert.equal(r.ok, true, r.error);
  assert.ok(f.got.lines.includes('RCPT TO:<ada@example.com>'));
  const b64 = f.got.data.split('\n').filter((l) => /^[A-Za-z0-9+/=]{4,}$/.test(l)).join('');
  assert.ok(Buffer.from(b64, 'base64').toString().includes('.starts with a dot'));
  assert.ok(f.got.data.includes('Message-ID:') && f.got.data.includes('Subject: Your key'));
});

test('smtp: a refused recipient is reported, and header injection is neutralised', async () => {
  const f = await fake({ rejectRcpt: true });
  const r = await smtpSend({ encryption: 'none', host: '127.0.0.1', port: f.port, from: 'a@b.test', to: 'x@y.test\r\nBcc: z@z.test', subject: 'S', text: 'T' });
  f.server.close();
  assert.equal(r.ok, false);
  assert.match(r.error, /refused/i);
  assert.ok(!f.got.lines.some((l) => /^Bcc/i.test(l)));
});

test('smtp: connection failure returns an error instead of throwing', async () => {
  const r = await smtpSend({ encryption: 'none', host: '127.0.0.1', port: 1, from: 'a@b.test', to: 'c@d.test', subject: 'S', text: 'T', timeoutMs: 2000 });
  assert.equal(r.ok, false);
});
