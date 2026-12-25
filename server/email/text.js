/** Content tools: variables with fallbacks, spintax, HTML sanitising, plain text, links, validation. */

const VAR_RE = /\{\{\s*([a-zA-Z_][\w.]*)\s*(?:\|\s*default\s*:\s*"([^"]*)"\s*)?\}\}/g;

export const STANDARD_VARS = ['first_name', 'last_name', 'full_name', 'email', 'company', 'phone', 'birthday', 'anniversary', 'unsubscribe_url'];

export function contactVars(c) {
  const parts = String(c.name ?? '').trim().split(/\s+/).filter(Boolean);
  let custom = {};
  try { custom = c.custom ? JSON.parse(c.custom) : {}; } catch { /* ignore */ }
  return {
    first_name: parts[0] ?? '', last_name: parts.slice(1).join(' '), full_name: parts.join(' '),
    email: c.email ?? '', company: c.company ?? '', phone: c.phone ?? '', birthday: c.birthday ?? '', anniversary: c.anniversary ?? '',
    ...Object.fromEntries(Object.entries(custom).map(([k, v]) => [k, String(v)])),
    ...(c.unsubscribe_url ? { unsubscribe_url: c.unsubscribe_url } : {}),
  };
}

/** Replace {{var}} and {{var | default: "x"}}. Unknown or empty values use the fallback, else an empty string. */
export function renderVars(text, vars, { escape = false } = {}) {
  const e = (s) => (escape ? String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])) : String(s));
  return String(text ?? '').replace(VAR_RE, (_, name, dflt) => {
    const key = name.startsWith('custom.') ? name.slice(7) : name;
    const v = vars[key];
    if (v != null && String(v).trim() !== '') return key === 'unsubscribe_url' ? String(v) : e(v);
    return dflt != null ? e(dflt) : '';
  });
}

export function usedVars(text) {
  const out = new Set();
  for (const m of String(text ?? '').matchAll(VAR_RE)) out.add(m[1].startsWith('custom.') ? m[1].slice(7) : m[1]);
  return [...out];
}

/** Variables used without a fallback that are not standard fields. Returned so the wizard can warn. */
export function variablesWithoutFallback(text) {
  return [...String(text ?? '').matchAll(VAR_RE)].filter((m) => m[2] == null && !['email', 'unsubscribe_url'].includes(m[1])).map((m) => m[1]);
}

const MAX_SPIN_DEPTH = 3;

/** Check spintax syntax. Variables {{...}} are ignored. Returns an error message or null. */
export function spintaxError(text) {
  const t = String(text ?? '').replace(/\{\{[^}]*\}\}/g, '');
  let depth = 0, max = 0;
  for (const ch of t) {
    if (ch === '{') { depth++; max = Math.max(max, depth); }
    else if (ch === '}') { depth--; if (depth < 0) return 'A closing } has no matching {.'; }
  }
  if (depth !== 0) return 'A { is not closed.';
  if (max > MAX_SPIN_DEPTH) return `Variations are nested more than ${MAX_SPIN_DEPTH} levels deep.`;
  if (/\{\s*\}/.test(t)) return 'There is an empty variation { }.';
  return null;
}

/** Expand {a|b|c} choices. Returns the text and the list of choices made so the variation can be recorded. */
export function expandSpintax(text, rng = Math.random) {
  const holds = [];
  let s = String(text ?? '').replace(/\{\{[^}]*\}\}/g, (m) => { holds.push(m); return `\u0000${holds.length - 1}\u0000`; });
  const choices = [];
  // Resolve innermost groups first.
  for (let guard = 0; guard < 500 && /\{[^{}]*\}/.test(s); guard++) {
    s = s.replace(/\{([^{}]*)\}/, (_, body) => {
      const opts = body.split('|');
      const i = Math.min(opts.length - 1, Math.floor(rng() * opts.length));
      choices.push(i);
      return opts[i];
    });
  }
  return { text: s.replace(/\u0000(\d+)\u0000/g, (_, i) => holds[Number(i)]), variation: choices.join('') };
}

/** Conservative HTML sanitiser for email content. Removes active content and unsafe URLs. */
export function sanitizeHtml(html) {
  let h = String(html ?? '');
  h = h.replace(/<!--[\s\S]*?-->/g, '');
  h = h.replace(/<\s*(script|iframe|object|embed|form|input|button|textarea|select|base|link|meta|applet|frame|frameset|svg|math|audio|video|canvas)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  h = h.replace(/<\s*\/?\s*(script|iframe|object|embed|form|input|button|textarea|select|base|link|meta|applet|frame|frameset|svg|math|audio|video|canvas|style\b[^>]*\bsrc)\b[^>]*>/gi, '');
  h = h.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  h = h.replace(/\s(href|src|action|background|poster)\s*=\s*("|')\s*(javascript|vbscript|data(?!:image\/(png|jpe?g|gif|webp)))\s*:[^"']*\2/gi, ' $1="#"');
  h = h.replace(/\s(href|src)\s*=\s*(javascript|vbscript):[^\s>]*/gi, ' $1="#"');
  h = h.replace(/expression\s*\(|url\s*\(\s*['"]?\s*javascript:/gi, '');
  return h;
}

export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<\s*(style|head)[\s\S]*?<\/\s*\1\s*>/gi, '')
    .replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, u, t) => { const label = t.replace(/<[^>]+>/g, '').trim(); return label && label !== u ? `${label} (${u})` : u; })
    .replace(/<\s*(div|p|h[1-6]|tr|li)\b[^>]*>/gi, '\n').replace(/<\s*br\s*\/?>/gi, '\n').replace(/<\/\s*(p|div|h[1-6]|tr|li|table)\s*>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function extractLinks(html) {
  return [...String(html ?? '').matchAll(/<a\b[^>]*\bhref\s*=\s*"([^"]*)"/gi)].map((m) => m[1]);
}

/** Replace trackable http(s) links with tracked URLs. `register(url)` returns a link id. */
export function trackLinks(html, register, makeUrl) {
  return String(html).replace(/(<a\b[^>]*\bhref\s*=\s*")([^"]*)(")/gi, (all, a, url, z) => {
    const u = url.replace(/&amp;/g, '&');
    if (!/^https?:\/\//i.test(u) || /data-no-track/.test(all) || /\/u\/[a-f0-9]{32}/.test(u)) return all;
    return a + makeUrl(register(u)) + z;
  });
}

export function validateContent({ subject, html, text, size }) {
  const errors = [], warnings = [];
  if (!String(subject ?? '').trim()) errors.push('Add a subject line.');
  if (!String(html ?? '').trim() && !String(text ?? '').trim()) errors.push('Add the email content.');
  for (const f of [subject, html, text]) {
    const e = spintaxError(f); if (e) { errors.push('Variations: ' + e); break; }
  }
  const all = `${subject ?? ''}${html ?? ''}${text ?? ''}`;
  if (!/\{\{\s*unsubscribe_url\s*\}\}/.test(all)) warnings.push('There is no unsubscribe link in your content. A footer with one will be added automatically.');
  for (const l of extractLinks(html)) {
    if (!l) warnings.push('A link has no address.');
    else if (!/^(https?:\/\/[^\s]+|mailto:[^\s]+|tel:[^\s]+|#|\{\{\s*unsubscribe_url\s*\}\})$/i.test(l.trim())) warnings.push(`This link may be invalid: ${l.slice(0, 80)}`);
  }
  const sz = size ?? Buffer.byteLength(String(html ?? ''));
  if (sz > 102000) warnings.push('The email is larger than 100 KB. Gmail may clip it.');
  if (/<img\b(?![^>]*\balt\s*=)/i.test(html ?? '')) warnings.push('Some images have no description (alt text).');
  if (/<(script|iframe|form|object|embed)\b/i.test(html ?? '')) warnings.push('Unsupported HTML was found. It will be removed when sending.');
  const noFallback = [...new Set(variablesWithoutFallback(all))];
  if (noFallback.length) warnings.push(`These fields have no fallback and will be blank when a contact has no value: ${noFallback.join(', ')}.`);
  return { errors, warnings };
}

export const DEFAULT_FOOTER_HTML = '<div style="margin-top:32px;padding-top:16px;border-top:1px solid #e5e5ea;font:12px/18px Arial,sans-serif;color:#6b6b7a;text-align:center">You are receiving this email because you agreed to hear from us. <a href="{{unsubscribe_url}}" style="color:#6b6b7a">Unsubscribe</a></div>';
