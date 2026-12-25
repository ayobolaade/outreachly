import dns from 'node:dns/promises';

/** DNS access is injectable so tests and offline use do not need the network. */
export const realResolver = {
  txt: async (name) => (await dns.resolveTxt(name)).map((r) => r.join('')),
  mx: async (name) => dns.resolveMx(name),
  a: async (name) => { try { return await dns.resolve4(name); } catch { return dns.resolve6(name); } },
};

const safe = async (fn) => { try { return { ok: true, value: await fn() }; } catch (e) { return { ok: false, code: e.code ?? 'ERROR' }; } };
const validDomain = (d) => /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(String(d ?? '').trim());
export const cleanDomain = (d) => String(d ?? '').trim().toLowerCase().replace(/^.*@/, '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');

const GUIDE = {
  spf: 'Add one TXT record on your domain, for example: v=spf1 include:your-provider.example ~all. Use the include value your email provider gives you, and keep a single SPF record.',
  dkim: 'Your email provider gives you a selector and a public key. Add them as a TXT record at selector._domainkey.yourdomain.',
  dmarc: 'Add a TXT record at _dmarc.yourdomain, for example: v=DMARC1; p=none; rua=mailto:you@yourdomain. Start with p=none, read the reports, then move to quarantine.',
};

export async function checkSpf(domainIn, r = realResolver) {
  const domain = cleanDomain(domainIn);
  if (!validDomain(domain)) return { check: 'spf', domain, status: 'error', issues: ['Enter a valid domain, for example yourbusiness.com.'], guidance: GUIDE.spf };
  const t = await safe(() => r.txt(domain));
  const records = t.ok ? t.value.filter((x) => /^v=spf1(\s|$)/i.test(x)) : [];
  const issues = [], info = [];
  if (!t.ok && !['ENODATA', 'ENOTFOUND'].includes(t.code)) issues.push('The DNS lookup failed. Try again in a moment.');
  if (!records.length) return { check: 'spf', domain, status: 'missing', record: null, issues: ['No SPF record found.', ...issues], guidance: GUIDE.spf };
  if (records.length > 1) issues.push('There is more than one SPF record. Receivers may reject all of them. Merge them into one.');
  const rec = records[0];
  const terms = rec.split(/\s+/).slice(1);
  const lookups = terms.filter((x) => /^[+\-~?]?(include:|a(:|\/|$)|mx(:|\/|$)|ptr|exists:)/i.test(x) || /^redirect=/i.test(x)).length;
  if (lookups > 10) issues.push(`The record needs ${lookups} DNS lookups. The limit is 10, so SPF may fail.`);
  if (terms.some((x) => /^[+\-~?]?ptr/i.test(x))) issues.push('The ptr mechanism is deprecated. Remove it.');
  const all = terms.find((x) => /^[+\-~?]?all$/i.test(x));
  if (!all && !terms.some((x) => /^redirect=/i.test(x))) issues.push('The record does not end with an "all" rule such as ~all or -all.');
  else if (all === '+all' || all === 'all') issues.push('The record ends with +all, which lets anyone send as your domain.');
  else if (all === '?all') issues.push('The record ends with ?all, which gives no protection.');
  else info.push(all === '-all' ? 'Strict policy: unlisted senders fail.' : 'Soft policy: unlisted senders are marked suspicious.');
  for (const x of terms) if (!/^[+\-~?]?(all|include:[^\s]+|a(:[^\s]+)?(\/\d+)?|mx(:[^\s]+)?(\/\d+)?|ptr(:[^\s]+)?|ip4:[^\s]+|ip6:[^\s]+|exists:[^\s]+)$/i.test(x) && !/^(redirect|exp)=/i.test(x)) { issues.push(`Unrecognised term: ${x.slice(0, 40)}`); break; }
  return { check: 'spf', domain, status: issues.length ? 'warning' : 'pass', record: rec, lookups, issues, info, guidance: issues.length ? GUIDE.spf : null };
}

export async function checkDkim(domainIn, selector, r = realResolver) {
  const domain = cleanDomain(domainIn);
  const sel = String(selector ?? '').trim();
  if (!validDomain(domain)) return { check: 'dkim', domain, selector: sel, status: 'error', issues: ['Enter a valid domain.'], guidance: GUIDE.dkim };
  if (!/^[a-z0-9._-]{1,63}$/i.test(sel)) return { check: 'dkim', domain, selector: sel, status: 'error', issues: ['Enter the DKIM selector from your email provider, for example "default" or "s1".'], guidance: GUIDE.dkim };
  const t = await safe(() => r.txt(`${sel}._domainkey.${domain}`));
  const rec = t.ok ? t.value.find((x) => /(^|;)\s*(v=DKIM1|p=)/i.test(x)) : null;
  if (!rec) return { check: 'dkim', domain, selector: sel, status: 'missing', record: null, issues: [`No DKIM record found at ${sel}._domainkey.${domain}.`], guidance: GUIDE.dkim };
  const tags = Object.fromEntries(rec.split(';').map((s) => s.trim().split(/=(.*)/s).slice(0, 2)).filter((x) => x[0]));
  const issues = [];
  if (tags.v && tags.v.toUpperCase() !== 'DKIM1') issues.push('The version tag should be v=DKIM1.');
  if (tags.p == null) issues.push('The public key (p=) is missing.');
  else if (tags.p.trim() === '') issues.push('The public key is empty, which means this key has been revoked.');
  else if (!/^[A-Za-z0-9+/=\s]+$/.test(tags.p)) issues.push('The public key contains characters that are not valid.');
  else if (tags.p.replace(/\s/g, '').length < 150) issues.push('The public key looks too short to be a 1024-bit or 2048-bit RSA key.');
  if (tags.k && !['rsa', 'ed25519'].includes(tags.k.toLowerCase())) issues.push(`Unsupported key type: ${tags.k}.`);
  return { check: 'dkim', domain, selector: sel, status: issues.length ? 'warning' : 'pass', record: rec.slice(0, 300), issues, guidance: issues.length ? GUIDE.dkim : null };
}

export async function checkDmarc(domainIn, r = realResolver) {
  const domain = cleanDomain(domainIn);
  if (!validDomain(domain)) return { check: 'dmarc', domain, status: 'error', issues: ['Enter a valid domain.'], guidance: GUIDE.dmarc };
  const t = await safe(() => r.txt(`_dmarc.${domain}`));
  const recs = t.ok ? t.value.filter((x) => /^v=DMARC1\s*;?/i.test(x)) : [];
  if (!recs.length) return { check: 'dmarc', domain, status: 'missing', record: null, issues: ['No DMARC record found.'], guidance: GUIDE.dmarc };
  const issues = [];
  if (recs.length > 1) issues.push('There is more than one DMARC record. Keep only one.');
  const tags = Object.fromEntries(recs[0].split(';').map((s) => s.trim().split(/=(.*)/s).slice(0, 2).map((x) => (x ?? '').trim())).filter((x) => x[0]));
  const p = String(tags.p ?? '').toLowerCase();
  const meaning = { none: 'Monitoring only. Failing mail is still delivered.', quarantine: 'Failing mail is sent to spam.', reject: 'Failing mail is rejected.' }[p];
  if (!meaning) issues.push('The policy (p=) is missing or not one of none, quarantine or reject.');
  if (p === 'none') issues.push('The policy is p=none, so DMARC is not protecting your domain yet.');
  if (!tags.rua) issues.push('There is no rua= address, so you will not receive aggregate reports.');
  if (tags.pct && Number(tags.pct) < 100) issues.push(`The policy applies to only ${tags.pct}% of mail.`);
  const align = [];
  if (tags.adkim?.toLowerCase() === 's') align.push('DKIM alignment is strict: the signing domain must match exactly.');
  if (tags.aspf?.toLowerCase() === 's') align.push('SPF alignment is strict: the return-path domain must match exactly.');
  if (align.length) issues.push(...align);
  return { check: 'dmarc', domain, status: !meaning ? 'warning' : issues.length ? 'warning' : 'pass', record: recs[0], policy: p || null, explanation: meaning ?? null, issues, guidance: issues.length ? GUIDE.dmarc : null };
}

/* ---------- address verification (PRD 14) ---------- */
const DISPOSABLE = new Set(['mailinator.com', 'guerrillamail.com', 'guerrillamail.net', '10minutemail.com', 'temp-mail.org', 'tempmail.com', 'tempmail.net', 'throwawaymail.com', 'yopmail.com', 'yopmail.fr', 'trashmail.com', 'trashmail.net', 'getnada.com', 'maildrop.cc', 'dispostable.com', 'sharklasers.com', 'grr.la', 'fakeinbox.com', 'mintemail.com', 'mohmal.com', 'emailondeck.com', 'spamgourmet.com', 'tempinbox.com', 'mailnesia.com', 'mytemp.email', 'burnermail.io', 'discard.email', 'moakt.com', 'tmpmail.org', 'tmpmail.net', 'inboxkitten.com', 'mail.tm', 'spambox.us', 'luxusmail.org', 'mailcatch.com', 'trbvm.com', 'wegwerfmail.de', 'e4ward.com', 'jetable.org', 'tempr.email', 'temp-mail.io', 'tempail.com', '33mail.com']);
const ROLES = new Set(['admin', 'administrator', 'info', 'support', 'sales', 'contact', 'hello', 'help', 'office', 'billing', 'accounts', 'accounting', 'marketing', 'hr', 'jobs', 'careers', 'press', 'team', 'service', 'enquiries', 'inquiries', 'webmaster', 'postmaster', 'abuse', 'noreply', 'no-reply', 'mail', 'feedback']);

export const isDisposable = (domain) => DISPOSABLE.has(domain) || [...DISPOSABLE].some((d) => domain.endsWith('.' + d));
export const isRole = (local) => ROLES.has(local.toLowerCase());

/** Verify one address. Mailbox probing is deliberately not done: it is unreliable and can harm your sending reputation. */
export async function verifyAddress(email, { r = realResolver, cache = new Map(), suppressed = new Set() } = {}) {
  const e = String(email ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) || e.length > 254 || /\.\./.test(e) || /^[.-]|[.-]@/.test(e)) return { email: e, status: 'invalid', reason: 'Not a valid address format' };
  const [local, domain] = e.split('@');
  if (!validDomain(domain)) return { email: e, status: 'invalid', reason: 'Not a valid domain' };
  if (suppressed.has(e)) return { email: e, status: 'invalid', reason: 'Previously bounced or suppressed' };
  if (isDisposable(domain)) return { email: e, status: 'disposable', reason: 'Disposable email service' };
  let dom = cache.get(domain);
  if (!dom) {
    const mx = await safe(() => r.mx(domain));
    if (mx.ok && mx.value.length) dom = { ok: true, mx: true };
    else if (mx.ok || ['ENODATA', 'ENOTFOUND'].includes(mx.code)) {
      const a = await safe(() => r.a(domain));
      dom = a.ok && a.value.length ? { ok: true, mx: false } : { ok: false, code: 'NODOMAIN' };
    } else dom = { ok: null, code: mx.code };
    cache.set(domain, dom);
  }
  if (dom.ok === false) return { email: e, status: 'invalid', reason: 'The domain cannot receive email' };
  if (dom.ok === null) return { email: e, status: 'unknown', reason: 'DNS lookup failed, try again later' };
  if (isRole(local)) return { email: e, status: 'role', reason: 'Role-based address (shared inbox)' };
  if (!dom.mx) return { email: e, status: 'risky', reason: 'No mail server record, only an address record' };
  return { email: e, status: 'valid', reason: 'Valid format and the domain accepts email' };
}
