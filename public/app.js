// Outreachly web client. No framework: hash routing, event delegation, every dynamic string escaped.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (p) => `<svg viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;
// Nigeria first as the default; append more countries here as they're needed, nothing else to change.
const COUNTRIES = [
  { code: 'NG', name: 'Nigeria', dial: '234', flag: '🇳🇬' },
  { code: 'GH', name: 'Ghana', dial: '233', flag: '🇬🇭' },
  { code: 'KE', name: 'Kenya', dial: '254', flag: '🇰🇪' },
  { code: 'ZA', name: 'South Africa', dial: '27', flag: '🇿🇦' },
  { code: 'US', name: 'United States', dial: '1', flag: '🇺🇸' },
  { code: 'GB', name: 'United Kingdom', dial: '44', flag: '🇬🇧' },
];
const countryOptions = (selected = 'NG') => COUNTRIES.map((c) => `<option value="${c.dial}"${c.code === selected ? ' selected' : ''}>${c.flag} ${c.name} (+${c.dial})</option>`).join('');
/** Combine a country-select dial code with a locally-typed number; leaves an already-international +... number untouched. */
function withDialCode(raw, dial) {
  const v = String(raw ?? '').trim();
  if (!v) return v;
  if (v.startsWith('+')) return v;
  const digits = v.replace(/[^\d]/g, '').replace(/^0+/, '');
  return digits.startsWith(dial) ? digits : dial + digits;
}
const ICON = {
  dash: ic('<rect x="3" y="3" width="7" height="9"/><rect x="14" y="3" width="7" height="5"/><rect x="14" y="12" width="7" height="9"/><rect x="3" y="16" width="7" height="5"/>'),
  wa: ic('<path d="M21 11.5a8.4 8.4 0 0 1-12.4 7.4L3 21l2-5.4A8.4 8.4 0 1 1 21 11.5z"/>'),
  mail: ic('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>'),
  users: ic('<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0"/>'),
  send: ic('<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/>'),
  check: ic('<path d="M20 6 9 17l-5-5"/>'),
  pause: ic('<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>'),
  alert: ic('<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>'),
  clock: ic('<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>'),
  menu: ic('<path d="M3 6h18M3 12h18M3 18h18"/>'),
  shield: ic('<path d="M12 3 4 6v6c0 5 3.4 8.2 8 9 4.6-.8 8-4 8-9V6z"/>'),
  gear: ic('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  out: ic('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>'),
};
const STATUS = {
  draft: ['info', 'clock', 'Draft'], scheduled: ['info', 'clock', 'Scheduled'], running: ['info', 'send', 'Sending'], paused: ['warning', 'pause', 'Paused'], completed: ['success', 'check', 'Completed'],
  queued: ['info', 'clock', 'Queued'], sent: ['success', 'check', 'Sent'], delivered: ['success', 'check', 'Delivered'], read: ['success', 'check', 'Read'],
  failed: ['danger', 'alert', 'Failed'], skipped: ['warning', 'pause', 'Skipped'],
};
const badge = (s) => { const [t, i, l] = STATUS[s] ?? ['info', 'clock', s]; return `<span class="badge b-${t}">${ICON[i]} ${esc(l)}</span>`; };
const plural = (n, one, many) => `${Number(n).toLocaleString('en-NG')} ${n === 1 ? one : many}`;
const fmt = (n) => Number(n ?? 0).toLocaleString('en-NG');
const when = (ms) => (ms ? new Date(ms).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' }) : '');

import { initEmail } from './email.js';
let token = null, me = null;
try { token = localStorage.getItem('outreachly-token'); } catch { /* storage unavailable */ }

async function api(path, { method = 'GET', body } = {}) {
  const r = await fetch('/api/v1' + path, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && token) { signOut(); }
  if (!r.ok) throw new Error(j.error || 'Something went wrong. Try again.');
  return j;
}
function say(msg) { $('#live').textContent = msg; }
function signOut() { token = null; me = null; try { localStorage.removeItem('outreachly-token'); sessionStorage.removeItem('outreachly-admin-back'); } catch { /* ignore */ } location.hash = '#/'; render(); }
const alertBox = (kind, msg) => `<div class="alert ${kind}" role="${kind === 'err' ? 'alert' : 'status'}">${ICON.alert}<p>${esc(msg)}</p></div>`;

/* ---------- views ---------- */
const naira = (n) => '₦' + Number(n).toLocaleString('en-NG');
let landingPlans = [], billing = 'month';
const planCard = (p) => {
  const yr = billing === 'year' && p.annual_price_ngn != null && !p.custom;
  const price = p.custom ? 'Custom' : naira(yr ? p.annual_price_ngn : p.price_ngn);
  const unit = p.custom ? '' : p.price_ngn === 0 ? '' : ` / ${yr ? 'year' : 'month'}`;
  const free = !p.custom && p.price_ngn > 0 && p.annual_price_ngn ? Math.round(12 - p.annual_price_ngn / p.price_ngn) : 0;
  return `<div class="plan${p.popular ? ' pop' : ''}">${p.popular ? '<span class="tag">Most popular</span>' : ''}<h3 class="h3">${esc(p.name)}</h3><div><span class="price">${price}</span><span class="muted" style="display:block;font-size:13px;line-height:18px">${unit.replace(" / ", "per ")}</span></div>${yr && free > 0 ? `<p class="caption" style="color:inherit">About ${free} months free</p>` : ''}${p.blurb ? `<p class="muted">${esc(p.blurb)}</p>` : ''}<ul class="plist">${p.features.map((f) => `<li>${tick}<span>${esc(f)}</span></li>`).join('')}</ul><a class="btn${p.popular ? '' : ' secondary'}" href="#/signin">${p.custom ? 'Contact Sales' : 'Get Started'}</a></div>`;
};
const plansHtml = () => landingPlans.map(planCard).join('');
const hasAnnual = () => landingPlans.some((p) => p.annual_price_ngn != null && !p.custom);
const tick = ICON.check;

async function landingView() {
  delete document.documentElement.dataset.theme;
  document.body.className = 'pub';
  document.title = 'Outreachly: WhatsApp and email outreach in one place';
  let plans = [];
  try { plans = (await (await fetch('/api/v1/plans')).json()).plans ?? []; } catch { /* hide pricing */ }
  landingPlans = plans; billing = 'month';
  const step = (n, h, t) => `<div class="feat"><span class="fi" style="font:800 16px/1 var(--font-sans)">${n}</span><h3 class="h3">${h}</h3><p class="muted">${t}</p></div>`;
  const feat = (icon, h, t) => `<div class="feat"><span class="fi">${ICON[icon]}</span><h3 class="h3">${h}</h3><p class="muted">${t}</p></div>`;
  $('#app').innerHTML = `
    <header class="lnav"><a class="brand" href="#/" aria-label="Outreachly home"><i></i>Outreachly</a>
      <nav class="links" aria-label="Site"><a href="#features">Features</a><a href="#how">How it works</a>${plans.length ? '<a href="#pricing">Pricing</a>' : ''}<a class="btn sm secondary" href="#/signin">Sign in</a><a class="btn sm" href="#/signin">Sign up</a></nav></header>
    <main>
      <section class="hero">
        <div class="copy">
          <span class="tag">WhatsApp + Email Outreach Platform</span>
          <h1 class="display">Send. Learn. Grow. Simplified Outreach</h1>
          <p class="lead">The all-in-one platform for WhatsApp and Email marketing. Orchestrate your outreach campaigns with powerful automation, smart scheduling, and real-time analytics.</p>
          <div class="row"><a class="btn" href="#/signin">${ICON.send} Get Started</a><a class="btn secondary" href="#how">See How It Works</a></div>
        </div>
        <div class="mockwrap" aria-hidden="true"><div class="mock">
          <div class="head"><strong>Weekend promo</strong><span class="badge b-info">${ICON.send} Sending</span></div>
          <div class="chat"><div class="bub out">Hi Folake, our weekend sale starts today.<small>10:42</small></div><div class="bub in">Great, what time do you open?</div></div>
          <div class="mini"><div><b>312</b><span>Sent</span></div><div><b>296</b><span>Delivered</span></div><div><b>148</b><span>Read</span></div></div>
        </div></div>
      </section>
      <section id="features" class="sect"><header><h2 class="h2">Powerful Features</h2><p class="muted">Everything you need to run successful outreach campaigns</p></header>
        <div class="feats">
          ${feat('wa', 'WhatsApp Sender', 'Bulk messaging, group sending, and auto-reply bots. Session-based automation with antiban protection.')}
          ${feat('mail', 'Email Campaigns', 'SMTP management, unlimited servers, rotation, and smart verification for maximum deliverability.')}
          ${feat('dash', 'Real-time Analytics', 'Track delivery rates, engagement metrics, and campaign performance with detailed reports.')}
          ${feat('shield', 'Secure & Private', 'Role-based access control, encrypted credentials, and secure session management.')}
          ${feat('clock', 'Smart Automation', 'Schedule campaigns, set sending intervals, and automate follow-ups for better engagement.')}
          ${feat('users', 'Team Collaboration', 'Multi-user support with role-based permissions and activity tracking.')}
        </div></section>
      <div class="band"><section id="how" class="sect"><header><h2 class="h2">How It Works</h2><p class="muted">Get started in minutes with our streamlined workflow</p></header>
        <div class="feats">
          ${step('01', 'Connect Your Channels', 'Add your WhatsApp sessions and configure SMTP servers securely.')}
          ${step('02', 'Create Your Campaign', 'Import contacts, craft your message, and set your sending schedule.')}
          ${step('03', 'Track & Optimize', 'Monitor performance in real-time and improve your results.')}
        </div></section></div>
      ${plans.length ? `<section id="pricing" class="sect"><header><h2 class="h2">Simple, Transparent Pricing</h2><p class="muted">Choose the plan that fits your needs. Already have your own SMTP server? Connect and verify it after you sign up for money off any plan below.</p></header>${hasAnnual() ? `<div class="toggle" role="group" aria-label="Billing period"><button class="btn sm secondary" type="button" data-bill="month" aria-pressed="true">Monthly</button><button class="btn sm secondary" type="button" data-bill="year" aria-pressed="false">Annual</button></div>` : ''}<div class="plans" id="plans" aria-live="polite">${plansHtml()}</div></section>` : ''}
      <div class="cta"><div class="inner"><h2 class="h2">Ready to start your outreach?</h2><a class="btn ink" href="#/signin">${ICON.send} Get Started</a></div></div>
    </main>
    <footer class="pfoot"><span class="brand"><i></i>Outreachly</span><span class="subtle">WhatsApp + Email Outreach Platform</span></footer>`;
}

async function completeProfileView() {
  shell('', `
    <div class="page-head"><div><h1 class="h1">Finish setting up your account</h1><p class="muted">Google only gave us your name and email. Two more details and you're in.</p></div></div>
    <form id="profilef" class="card" style="max-width:480px">
      <div class="field"><label for="pfp">Phone number</label><input id="pfp" class="input" required autocomplete="tel" placeholder="080..."></div>
      <div class="field"><label for="pfb">Business name</label><input id="pfb" class="input" required autocomplete="organization" placeholder="Your company"></div>
      <div id="pferr"></div><button class="btn" type="submit">Continue</button>
    </form>`, 'Finish setting up');
}

async function loginView() {
  delete document.documentElement.dataset.theme;
  document.body.className = 'pub';
  document.title = 'Sign in · Outreachly';
  let cfg = { google: null, dev_login: true };
  try { cfg = await (await fetch('/api/v1/config')).json(); } catch { /* use defaults */ }
  $('#app').innerHTML = `<div class="auth">
    <aside class="art"><a class="brand" href="#/" style="color:#fff"><i></i>Outreachly</a>
      <div style="display:grid;gap:20px"><h2>Send. Learn. Grow.</h2><p>The all-in-one platform for WhatsApp and Email marketing.</p>
      <div class="chat" style="background:rgba(255,255,255,.06)"><div class="bub out">Your order has shipped.<small>09:15</small></div><div class="bub in">Thank you!</div></div></div>
      <span class="caption" style="color:var(--rail-text)">WhatsApp + Email Outreach Platform</span></aside>
    <main class="form"><div class="box">
      <h1 class="h1">Sign in or sign up</h1>
      <p class="muted">Use your Google account. New here? The same button creates your account automatically — nothing extra to fill in.</p>
      <div id="lerr">${cfg.google_error ? alertBox('err', cfg.google_error) : ''}</div>
      ${cfg.google ? `<button class="btn" id="google" type="button">Continue with Google</button>` : ''}
      ${cfg.dev_login ? `<form id="login" style="display:grid;gap:16px">
        ${cfg.google ? '<p class="hint">Testing sign-in</p>' : ''}
        <div class="field"><label for="le">Email</label><input id="le" class="input" type="email" required autocomplete="email" placeholder="you@company.com"></div>
        <div class="field"><label for="ln">Your name</label><input id="ln" class="input" autocomplete="name"></div>
        <button class="btn ${cfg.google ? 'secondary' : ''}" type="submit">Continue</button></form>` : ''}
      ${!cfg.google && !cfg.dev_login ? '<p class="muted">Sign-in is not configured yet.</p>' : ''}
      <a href="#/" class="hint">Back to home</a>
    </div></main></div>`;
  window.__google = cfg.google;
}

async function googleSignIn(cfg) {
  const V = '10.14.1';
  const { initializeApp } = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-app.js`);
  const { getAuth, GoogleAuthProvider, signInWithPopup } = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-auth.js`);
  const auth = getAuth(initializeApp(cfg));
  const cred = await signInWithPopup(auth, new GoogleAuthProvider());
  return cred.user.getIdToken();
}

function shell(active, inner, title) {
  delete document.documentElement.dataset.theme;
  document.body.className = '';
  const link = (href, key, icon, label) => `<a class="nav" href="#/${href}" ${active === key ? 'aria-current="page"' : ''}>${ICON[icon]}<span>${label}</span></a>`;
  let adminBack = null;
  try { adminBack = JSON.parse(sessionStorage.getItem('outreachly-admin-back') || 'null'); } catch { /* ignore */ }
  $('#app').innerHTML = `
    ${adminBack ? `<div class="alert warn" role="status" style="border-radius:0"><div style="display:flex;justify-content:space-between;align-items:center;width:100%"><span>Viewing as <strong>${esc(me?.email)}</strong> (customer)</span><button class="btn sm secondary" id="back-to-admin" type="button">Return to admin</button></div></div>` : ''}
    <div class="top"><button class="btn ghost sm" id="menu" aria-label="Open menu" aria-expanded="false">${ICON.menu}</button><strong>Outreachly</strong></div>
    <div class="shell">
      <nav class="side" id="side" aria-label="Main"><div class="brand"><i></i>Outreachly</div>
        <div class="sec">Workspace</div>
        ${link('dashboard', 'dashboard', 'dash', 'Dashboard')}
        ${link('whatsapp', 'whatsapp', 'wa', 'WhatsApp broadcasts')}
        ${link('email', 'email', 'mail', 'Email campaigns')}
        ${link('contacts/whatsapp', 'contacts-whatsapp', 'users', 'WhatsApp contacts')}
        ${link('contacts/email', 'contacts-email', 'users', 'Email contacts')}
        ${link('settings', 'settings', 'gear', 'Settings')}
        ${me?.role === 'admin' ? `<div class="sec">Administration</div>${link('admin', 'admin', 'shield', 'Admin console')}` : ''}
        <div class="grow"></div>
        <div class="who">${esc(me?.name)}<br>${esc(me?.email)}<br><span class="badge ${me?.role === 'admin' ? 'b-info' : 'b-success'}" style="margin-top:4px">${me?.role === 'admin' ? 'Administrator' : 'Customer'}</span></div>
        <button class="nav" id="out" style="background:none;border:0;cursor:pointer;font:inherit;width:100%">${ICON.out}<span>Sign out</span></button>
      </nav>
      <main class="main" id="main" tabindex="-1">${inner}</main>
    </div>`;
  document.title = `${title} · Outreachly`;
}

async function dashboardView() {
  const d = await api('/dashboard');
  const c = await api('/campaigns');
  const wa = d.today.whatsapp, em = d.today.email;
  const pct = (a) => (a.cap ? Math.min(100, Math.round((a.sent / a.cap) * 100)) : 0);
  shell('dashboard', `
    <div class="page-head"><div><h1 class="h1">Dashboard</h1><p class="muted">What is going out today and what needs attention.</p></div>
      <div class="row"><a class="btn" href="#/new/whatsapp">${ICON.wa} New WhatsApp broadcast</a><a class="btn secondary" href="#/email/new">${ICON.mail} New email</a></div></div>
    ${d.failed ? alertBox('warn', `${fmt(d.failed)} messages have failed. Open a campaign to see why.`) : ''}
    <div class="grid">
      <div class="card stat"><div class="n">${fmt(d.opted_in)}</div><div class="l">Contacts who can be messaged</div><div class="hint">${fmt(d.contacts)} in total, ${fmt(d.opted_out)} opted out</div></div>
      <div class="card stat"><div class="n">${fmt(d.running)}</div><div class="l">Campaigns sending now</div><div class="hint">${fmt(d.campaigns)} campaigns in total</div></div>
      <div class="card stat"><div class="n">${fmt(wa.sent)} <span class="muted h3">/ ${fmt(wa.cap)}</span></div><div class="l">WhatsApp sent today</div><div class="progress" role="progressbar" aria-label="WhatsApp daily limit used" aria-valuenow="${pct(wa)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct(wa)}%"></i></div></div>
      <div class="card stat"><div class="n">${fmt(em.sent)} <span class="muted h3">/ ${fmt(em.cap)}</span></div><div class="l">Emails sent today</div><div class="progress" role="progressbar" aria-label="Email daily limit used" aria-valuenow="${pct(em)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct(em)}%"></i></div></div>
    </div>
    <section class="grid" style="grid-template-columns:1fr"><h2 class="h3">Recent campaigns</h2>${campaignTable(c.campaigns.slice(0, 6), true)}</section>`, 'Dashboard');
}

function campaignTable(rows, showChannel) {
  if (!rows.length) return `<div class="wrap"><div class="empty"><p>No campaigns yet. Create your first one to see it here.</p></div></div>`;
  return `<div class="wrap" role="region" aria-label="Campaigns" tabindex="0"><table><thead><tr><th scope="col">Campaign</th>${showChannel ? '<th scope="col">Channel</th>' : ''}<th scope="col" class="num">Sent</th><th scope="col" class="num">Failed</th><th scope="col">Status</th></tr></thead><tbody>${
    rows.map((c) => `<tr><td><a href="#/campaign/${c.id}">${esc(c.name)}</a></td>${showChannel ? `<td>${c.channel === 'whatsapp' ? 'WhatsApp' : 'Email'}</td>` : ''}<td class="num">${fmt(c.sent)} / ${fmt(c.total)}</td><td class="num">${fmt(c.failed)}</td><td>${badge(c.status)}</td></tr>`).join('')}</tbody></table></div>`;
}

const waTabs = (active) => `<nav class="tabs" aria-label="WhatsApp sections">${[['', 'Broadcasts'], ['groups', 'Groups'], ['auto-reply', 'Auto-reply']].map(([h, l]) => `<a href="#/whatsapp${h ? '/' + h : ''}" ${active === h ? 'aria-current="page"' : ''}>${l}</a>`).join('')}</nav>`;

async function groupsView(editingId = '') {
  const { groups } = await api('/groups');
  let editor = '';
  if (editingId) {
    const g = groups.find((x) => String(x.id) === String(editingId));
    if (g) {
      const [{ contacts: wa }, { contacts: em }] = await Promise.all([api('/contacts?channel=whatsapp'), api('/contacts?channel=email')]);
      const rows = [...wa.map((c) => ({ ...c, chan: 'WhatsApp' })), ...em.map((c) => ({ ...c, chan: 'Email' }))];
      editor = `<form id="membersf" class="card" data-id="${g.id}" style="max-width:640px">
        <h2 class="h3">Add contacts to "${esc(g.name)}"</h2>
        <p class="muted">Tick everyone who should be in this group. Unticking someone takes them out of it.</p>
        ${rows.length ? `<div class="wrap" style="max-height:360px;overflow:auto"><table><thead><tr><th scope="col"><span class="sr">In group</span></th><th scope="col">Name</th><th scope="col">Channel</th><th scope="col">Contact</th></tr></thead><tbody>${
          rows.map((c) => `<tr><td><input type="checkbox" class="mem" value="${c.id}" ${c.group_id === g.id ? 'checked' : ''} aria-label="Include ${esc(c.name || c.phone || c.email)}"></td><td>${esc(c.name || 'No name')}</td><td>${c.chan}</td><td>${esc(c.phone || c.email || '')}</td></tr>`).join('')
        }</tbody></table></div>` : '<p class="muted">No contacts yet. Add some from the Contacts pages first.</p>'}
        <div id="memerr"></div>
        <div class="row" style="margin-top:12px"><button class="btn" type="submit">Save members</button><a class="btn ghost" href="#/whatsapp/groups">Cancel</a></div>
      </form>`;
    }
  }
  shell('whatsapp', `
    <div class="page-head"><div><h1 class="h1">WhatsApp groups</h1><p class="muted">Put contacts into groups, then send a broadcast to one group.</p></div></div>
    ${waTabs('groups')}
    <form id="groupf" class="card" style="max-width:520px"><h2 class="h3">New group</h2>
      <div class="field"><label for="gn">Group name</label><input id="gn" class="input" required maxlength="60" placeholder="VIP customers"></div>
      <div id="gerr"></div><button class="btn" type="submit">Create group</button></form>
    ${groups.length ? `<div class="wrap" role="region" aria-label="Groups" tabindex="0"><table><thead><tr><th scope="col">Group</th><th scope="col" class="num">Contacts</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>${
      groups.map((g) => `<tr><td>${esc(g.name)}</td><td class="num">${fmt(g.members)}</td><td class="num"><a class="btn ghost sm" href="#/whatsapp/groups?edit=${g.id}">Add contacts</a> <a class="btn ghost sm" href="#/new/whatsapp?group=${g.id}">Send to group</a><button class="btn ghost sm" data-act="grp-del" data-id="${g.id}" aria-label="Delete ${esc(g.name)}">Delete</button></td></tr>`).join('')}</tbody></table></div>`
      : '<div class="wrap"><div class="empty"><p>No groups yet. Create one, then assign contacts to it from the Contacts page.</p></div></div>'}
    ${editor}`, 'Groups');
}

async function autoReplyView() {
  const { rules } = await api('/auto-replies');
  shell('whatsapp', `
    <div class="page-head"><div><h1 class="h1">Auto-reply</h1><p class="muted">Reply automatically when a customer's message contains a keyword.</p></div></div>
    ${waTabs('auto-reply')}
    <form id="rulef" class="card" style="max-width:720px"><h2 class="h3">New rule</h2>
      <div class="field"><label for="rk">When the message contains</label><input id="rk" class="input" required maxlength="60" placeholder="price"></div>
      <div class="field"><label for="rr">Reply with</label><textarea id="rr" required maxlength="1000" placeholder="Our plans start at ..."></textarea></div>
      <div id="rerr"></div><button class="btn" type="submit">Add rule</button></form>
    ${rules.length ? `<div class="wrap" role="region" aria-label="Auto-reply rules" tabindex="0"><table><thead><tr><th scope="col">Keyword</th><th scope="col">Reply</th><th scope="col">Status</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>${
      rules.map((r) => `<tr><td>${esc(r.keyword)}</td><td>${esc(r.reply)}</td><td>${r.active ? '<span class="badge b-success">' + ICON.check + ' On</span>' : '<span class="badge b-warning">' + ICON.pause + ' Off</span>'}</td><td class="num"><button class="btn ghost sm" data-act="rule-toggle" data-id="${r.id}" data-on="${r.active ? 0 : 1}">${r.active ? 'Turn off' : 'Turn on'}</button><button class="btn ghost sm" data-act="rule-del" data-id="${r.id}" aria-label="Delete rule ${esc(r.keyword)}">Delete</button></td></tr>`).join('')}</tbody></table></div>`
      : '<div class="wrap"><div class="empty"><p>No rules yet. Words like STOP are reserved for opting out.</p></div></div>'}`, 'Auto-reply');
}

async function channelView(channel) {
  const [{ campaigns }, d] = await Promise.all([api('/campaigns?channel=' + channel), api(`/channels/${channel}/summary`)]);
  const wa = channel === 'whatsapp';
  const name = wa ? 'WhatsApp' : 'Email';
  const t = d.totals, p = d.pace;
  const rate = (n, of) => (of ? Math.round((n / of) * 100) + '%' : 'None yet');
  const max = Math.max(1, ...d.daily.map((x) => x.sent));
  const short = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('en-NG', { day: 'numeric', month: 'short' });
  const used = p.cap ? Math.min(100, Math.round((p.sent_today / p.cap) * 100)) : 0;
  shell(channel, `
    <div class="page-head"><div><h1 class="h1">${name} dashboard</h1><p class="muted">${wa ? 'Broadcasts, delivery and sending health for your WhatsApp number.' : 'Campaigns, delivery and sending health for your email.'}</p></div>
      <a class="btn" href="#/new/${channel}">${ICON.send} New ${wa ? 'broadcast' : 'campaign'}</a></div>
    ${wa ? waTabs('') : ''}
    ${t.failed && t.sent && t.failed / (t.sent + t.failed) > 0.05 ? alertBox('warn', `More than 5% of ${name} messages have failed. Check the reasons below before sending more.`) : ''}
    <div class="grid">
      <div class="card stat"><div class="n">${fmt(t.sent)}</div><div class="l">Sent</div></div>
      <div class="card stat"><div class="n">${rate(t.delivered, t.sent)}</div><div class="l">Delivered</div>${wa ? '' : '<div class="hint">Delivery reports need the email provider</div>'}</div>
      ${wa ? `<div class="card stat"><div class="n">${rate(t.read_, t.sent)}</div><div class="l">Read</div></div>` : ''}
      <div class="card stat"><div class="n">${fmt(t.failed)}</div><div class="l">Failed</div></div>
      <div class="card stat"><div class="n">${fmt(t.queued)}</div><div class="l">Waiting to send</div></div>
      <div class="card stat"><div class="n">${fmt(d.reachable)}</div><div class="l">Contacts you can reach</div><div class="hint">Opted in, with ${wa ? 'a WhatsApp number' : 'an email address'}</div></div>
    </div>
    <div class="two">
      <section class="card"><h2 class="h3">Daily limit</h2>
        <div><div class="row" style="justify-content:space-between"><span class="label">Today</span><span class="muted">${fmt(p.sent_today)} of ${fmt(p.cap)}</span></div>
          <div class="progress" role="progressbar" aria-label="${name} daily limit used" aria-valuenow="${used}" aria-valuemin="0" aria-valuemax="100" style="margin-top:8px"><i style="width:${used}%"></i></div></div></section>
      <section class="card"><h2 class="h3">Why messages failed</h2>${d.failures.length ? `<dl class="kv">${d.failures.map((f) => `<dt>${esc(f.reason)}</dt><dd class="num">${fmt(f.n)}</dd>`).join('')}</dl>`
        : '<p class="muted">No failures so far.</p>'}</section>
    </div>
    <section class="card"><h2 class="h3">Sent in the last 14 days</h2>
      <div class="bars" role="img" aria-label="Messages sent per day over the last 14 days. ${esc(d.daily.map((x) => short(x.day) + ': ' + x.sent).join('. '))}">
        ${d.daily.map((x) => `<div class="bar"><span class="v">${x.sent || ''}</span><i style="height:${Math.round((x.sent / max) * 100)}%"></i><span class="d">${esc(short(x.day))}</span></div>`).join('')}</div></section>
    <section><h2 class="h3" style="margin-bottom:16px">${name} campaigns</h2>${campaignTable(campaigns, false)}</section>`, name + ' dashboard');
}

/** Shared by newView (create) and editView (edit a draft): same fields, different submit target. */
function campaignFormHtml(channel, groups, c = null, preGroup = '') {
  const wa = channel === 'whatsapp';
  const v = (k, d = '') => esc(c ? c[k] ?? d : d);
  return `
      <div class="field"><label for="cn">Campaign name</label><input id="cn" class="input" required maxlength="120" value="${v('name')}" placeholder="${wa ? 'Black Friday broadcast' : 'November newsletter'}"><span class="hint">Only you and your team see this.</span></div>
      ${wa ? `<div class="field"><label for="ct">Approved template name (optional)</label><input id="ct" class="input" value="${v('template')}" placeholder="black_friday_offer" pattern="[a-z0-9_]+"><span class="hint">WhatsApp requires an approved template to start a conversation. Leave empty to test with the simulator.</span></div>
      <label class="check"><input type="checkbox" id="cu" ${c?.use_name ? 'checked' : ''}><span>Insert each contact's first name as the first variable of the template</span></label>` : `<div class="field"><label for="cs">Subject</label><input id="cs" class="input" required maxlength="200" value="${v('subject')}"></div>`}
      ${groups.length ? `<div class="field"><label for="cg">Send to</label><select id="cg"><option value="">All contacts who agreed</option>${groups.map((g) => `<option value="${g.id}"${String(g.id) === String(c?.group_id ?? preGroup) ? ' selected' : ''}>${esc(g.name)} (${fmt(g.members)})</option>`).join('')}</select></div>` : ''}
      <div class="field"><label for="cb">Message</label><textarea id="cb" required maxlength="4096" placeholder="Hello {{name}}, ...">${v('body')}</textarea><span class="hint">Use {{name}} to insert the contact's first name.${wa ? '' : ' An unsubscribe link is added automatically.'}</span></div>
      ${wa ? `<div class="field"><label for="cvar">Alternate wordings (optional, one per line)</label><textarea id="cvar" placeholder="Hi {{name}}, ...&#10;Hey {{name}}, ...">${(c ? JSON.parse(c.variants || '[]') : []).map(esc).join('\n')}</textarea><span class="hint">Each recipient randomly gets your message above or one of these. Looser-looking than identical copy sent to everyone.</span></div>
      <fieldset style="border:1px solid var(--border);border-radius:8px;padding:12px;margin:0"><legend class="label">Attach media (optional)</legend>
        <div class="two"><div class="field"><label for="cmu">Public image/video/file link</label><input id="cmu" class="input" type="url" value="${v('media_url')}" placeholder="https://..."></div>
        <div class="field"><label for="cmt">Type</label><select id="cmt">${['image', 'video', 'document', 'audio'].map((x) => `<option value="${x}"${(c?.media_type ?? 'image') === x ? ' selected' : ''}>${x[0].toUpperCase() + x.slice(1)}</option>`).join('')}</select></div></div>
        <div class="field"><label for="cmc">Caption (optional, defaults to the message above)</label><input id="cmc" class="input" maxlength="1024" value="${v('media_caption')}"></div></fieldset>
      <div class="field"><label for="cpoll">Quick-reply options (optional, up to 3, one per line)</label><textarea id="cpoll" placeholder="Yes&#10;No&#10;Maybe">${(c ? JSON.parse(c.poll_options || '[]') : []).map(esc).join('\n')}</textarea><span class="hint">Sends up to 3 tappable reply buttons with your message. WhatsApp's official sending API has no native poll, so this is the closest equivalent, not a real poll.</span></div>` : ''}
      <div id="cerr"></div>`;
}

async function newView(channel, preGroup = '') {
  const wa = channel === 'whatsapp';
  const { groups } = await api('/groups');
  shell(channel, `<div class="page-head"><div><h1 class="h1">New ${wa ? 'WhatsApp broadcast' : 'email campaign'}</h1></div></div>
    <form id="newc" class="card" data-channel="${channel}" style="max-width:720px">
      ${campaignFormHtml(channel, groups, null, preGroup)}
      <div class="row"><button class="btn" type="submit">Save draft</button><a class="btn secondary" href="#/${channel}">Cancel</a></div>
    </form>`, 'New campaign');
}

async function editView(id) {
  const { campaign: c } = await api('/campaigns/' + id);
  if (c.status !== 'draft') { location.hash = '#/campaign/' + id; return; }
  const { groups } = await api('/groups');
  shell(c.channel, `<div class="page-head"><div><h1 class="h1">Edit draft</h1></div></div>
    <form id="editc" class="card" data-id="${c.id}" style="max-width:720px">
      ${campaignFormHtml(c.channel, groups, c)}
      <div class="row"><button class="btn" type="submit">Save changes</button><a class="btn secondary" href="#/campaign/${c.id}">Cancel</a></div>
    </form>`, 'Edit draft');
}

async function campaignView(id) {
  const { campaign: c, counts: k, audience: a, messages } = await api('/campaigns/' + id);
  const total = k.queued + k.sent + k.delivered + k.read_ + k.failed + k.skipped;
  const done = k.sent + k.delivered + k.read_;
  const wa = c.channel === 'whatsapp';
  const variants = wa ? JSON.parse(c.variants || '[]') : [];
  const pollOptions = wa ? JSON.parse(c.poll_options || '[]') : [];
  const actions = c.status === 'draft' ? `<a class="btn secondary" href="#/campaign/${c.id}/edit">${ICON.send} Edit draft</a><button class="btn" id="launch-ask" ${a.eligible ? '' : 'disabled'}>${ICON.send} Launch campaign</button>`
    : c.status === 'scheduled' ? `<button class="btn secondary" data-act="cancel-schedule" data-id="${c.id}">Cancel schedule</button>`
    : c.status === 'running' ? `<button class="btn secondary" data-act="pause" data-id="${c.id}">${ICON.pause} Pause</button>`
    : c.status === 'paused' ? `<button class="btn" data-act="resume" data-id="${c.id}">${ICON.send} Resume</button>` : '';
  shell(c.channel, `
    <div class="page-head"><div><h1 class="h1">${esc(c.name)}</h1><div class="row" style="margin-top:8px">${badge(c.status)}<span class="muted">${wa ? 'WhatsApp' : 'Email'}</span>${c.status === 'scheduled' ? `<span class="muted">Sends ${esc(when(c.scheduled_at))}</span>` : ''}</div></div><div class="row">${actions}</div></div>
    ${c.pause_reason ? alertBox('warn', c.pause_reason) : ''}
    <div id="cmsg"></div>
    ${a ? `<div class="card"><h2 class="h3">Before you launch</h2>
      <p>${plural(a.eligible, 'contact', 'contacts')} will receive this ${wa ? 'broadcast' : 'email'}. Only contacts who opted in, have not opted out, and have not had a campaign message in the last 7 days are included.</p>
      <div class="grid"><div><div class="label">Daily limit</div><div class="muted">Up to ${fmt(a.daily_cap_today)} today</div></div>
        <div><div class="label">Estimated time</div><div class="muted">${a.estimated_days ? `About ${fmt(a.estimated_days)} day${a.estimated_days === 1 ? '' : 's'}` : 'None'}</div></div>
        ${wa ? `<div><div class="label">Estimated Meta cost</div><div class="muted">₦${fmt(a.estimated_cost_ngn)} <span class="subtle">(about $${a.estimated_cost_usd.toFixed(2)})</span></div><div class="hint">${esc(a.cost_note)}</div></div>` : ''}</div>
      ${wa ? `<div class="field" style="max-width:320px"><label for="csched">Schedule for later (optional)</label><input id="csched" class="input" type="datetime-local"></div>` : ''}
      <div id="launch-box" hidden class="alert warn">${ICON.alert}<div style="display:grid;gap:12px"><p id="launch-box-text" data-default="This starts sending to ${plural(a.eligible, 'person', 'people')}. You can pause at any time.">This starts sending to ${plural(a.eligible, 'person', 'people')}. You can pause at any time.</p><div class="row"><button class="btn" data-act="launch" data-id="${c.id}">Confirm</button><button class="btn secondary" id="launch-cancel">Not yet</button></div></div></div></div>` : ''}
    <div class="grid">
      <div class="card stat"><div class="n">${fmt(done)} <span class="muted h3">/ ${fmt(total)}</span></div><div class="l">Sent</div>${total ? `<div class="progress"><i style="width:${Math.round((done / total) * 100)}%"></i></div>` : ''}</div>
      <div class="card stat"><div class="n">${fmt(k.queued)}</div><div class="l">Waiting to send</div></div>
      <div class="card stat"><div class="n">${fmt(k.delivered + k.read_)}</div><div class="l">Delivered</div></div>
      <div class="card stat"><div class="n">${fmt(k.failed)}</div><div class="l">Failed</div></div></div>
    <div class="card"><h2 class="h3">Message</h2>${c.subject ? `<p><strong>${esc(c.subject)}</strong></p>` : ''}<p class="muted" style="white-space:pre-wrap">${esc(c.body)}</p>${c.template ? `<p class="hint">Template: <code>${esc(c.template)}</code></p>` : ''}
      ${variants.length ? `<p class="hint">${plural(variants.length, 'alternate wording', 'alternate wordings')} in rotation alongside this one.</p>` : ''}
      ${c.media_url ? `<p class="hint">Attached ${esc(c.media_type)}: <a href="${esc(c.media_url)}" target="_blank" rel="noopener">${esc(c.media_url)}</a></p>` : ''}
      ${pollOptions.length ? `<p class="hint">Quick-reply buttons: ${pollOptions.map(esc).join(', ')}</p>` : ''}</div>
    <section><h2 class="h3" style="margin-bottom:16px">Recent messages</h2>${messages.length ? `<div class="wrap" role="region" aria-label="Messages" tabindex="0"><table><thead><tr><th scope="col">Contact</th><th scope="col">${wa ? 'Number' : 'Email'}</th><th scope="col">Status</th><th scope="col">Time</th></tr></thead><tbody>${
      messages.map((m) => `<tr><td>${esc(m.name || 'No name')}</td><td>${esc(wa ? m.phone : m.email)}</td><td>${badge(m.status)}${m.error ? `<div class="hint">${esc(m.error)}</div>` : ''}</td><td class="subtle">${esc(when(m.sent_at))}</td></tr>`).join('')}</tbody></table></div>` : `<div class="wrap"><div class="empty"><p>Messages appear here once the campaign starts.</p></div></div>`}</section>`, c.name);
}

// WhatsApp contacts and email contacts are two separate address books (separate pages, separate
// imports, separate tables) — a person on both channels is two distinct rows, never one shared record.
let contactsChannel = 'whatsapp';
async function contactsView(channel = 'whatsapp') {
  contactsChannel = channel;
  const wa = channel === 'whatsapp';
  const [{ contacts }, { groups }] = await Promise.all([api('/contacts?channel=' + channel), api('/groups')]);
  const gsel = (id, cur) => `<select id="${id}">${'<option value="">No group</option>'}${groups.map((g) => `<option value="${g.id}"${g.id === cur ? ' selected' : ''}>${esc(g.name)}</option>`).join('')}</select>`;
  shell('contacts-' + channel, `
    <div class="page-head"><div><h1 class="h1">${wa ? 'WhatsApp contacts' : 'Email contacts'}</h1><p class="muted">Only people who agreed to hear from you can be messaged. ${wa ? 'This list is separate from your email contacts.' : 'This list is separate from your WhatsApp contacts.'}</p></div></div>
    <div class="two">
      <form id="addc" class="card" data-channel="${channel}"><h2 class="h3">Add a contact</h2>
        <div class="field"><label for="an">Name</label><input id="an" class="input" maxlength="120"></div>
        ${wa ? `<div class="field"><label for="ap">WhatsApp number</label><div class="row" style="gap:8px"><label class="sr" for="apc">Country</label><select id="apc" style="flex:0 0 auto;max-width:160px">${countryOptions()}</select><input id="ap" class="input" inputmode="tel" placeholder="803 123 4567" style="flex:1"></div></div>`
          : `<div class="field"><label for="ae">Email</label><input id="ae" class="input" type="email"></div>`}
        ${groups.length ? `<div class="field"><label for="ag">Group</label>${gsel('ag', null)}</div>` : ''}
        <label class="check"><input type="checkbox" id="ao"><span>This person agreed to receive messages from me</span></label>
        <div id="aerr"></div><button class="btn" type="submit">Add contact</button></form>
      <form id="impc" class="card" data-channel="${channel}"><h2 class="h3">Import from a file</h2>
        <div class="field"><label for="icf">Upload a CSV file</label><input id="icf" class="input" type="file" accept=".csv,text/csv,text/plain"><span class="hint" id="icfs">Columns: name, ${wa ? 'phone' : 'email'}. You can also paste rows below.</span></div>
        <div class="field"><label for="ic">Or paste CSV rows</label><textarea id="ic" placeholder="${wa ? 'name,phone&#10;Tolu Bakare,0803 123 4567' : 'name,email&#10;Tolu Bakare,tolu@example.com'}"></textarea>${wa ? '<span class="hint">Numbers starting with 0 are read as Nigerian numbers.</span>' : ''}</div>
        ${groups.length ? `<div class="field"><label for="ig">Add to group</label>${gsel('ig', null)}</div>` : ''}
        <label class="check"><input type="checkbox" id="icon"><span>Everyone in this list agreed to receive messages from me</span></label>
        <div id="ierr"></div><button class="btn secondary" type="submit">Import contacts</button></form>
    </div>
    ${wa ? `<form id="blocklistf" class="card"><h2 class="h3">WhatsApp block list</h2>
      <p class="muted">Numbers here never receive a WhatsApp broadcast, even if they've opted in. Use this for numbers that complained or that you simply don't want to message.</p>
      <div class="field"><label for="blnums">Numbers to block, one per line</label><textarea id="blnums" placeholder="0803 123 4567"></textarea></div>
      <div id="blerr"></div><button class="btn secondary" type="submit">Block numbers</button></form>` : ''}
    ${contacts.length ? `<div class="wrap" role="region" aria-label="${wa ? 'WhatsApp contacts' : 'Email contacts'}" tabindex="0"><table><thead><tr><th scope="col">Name</th><th scope="col">${wa ? 'WhatsApp' : 'Email'}</th><th scope="col">Consent</th>${groups.length ? '<th scope="col">Group</th>' : ''}<th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>${
      contacts.map((c) => `<tr><td>${esc(c.name || 'No name')}</td><td>${esc(wa ? c.phone : c.email)}${wa && c.wa_blocked ? ' <span class="badge b-danger">Blocked</span>' : ''}</td><td>${c.opted_out_at ? '<span class="badge b-danger">' + ICON.alert + ' Opted out</span>' : c.opted_in ? '<span class="badge b-success">' + ICON.check + ' Opted in</span>' : '<span class="badge b-warning">' + ICON.pause + ' No consent</span>'}</td>${groups.length ? `<td><label class="sr" for="g${c.id}">Group for ${esc(c.name || c.phone || c.email)}</label><select id="g${c.id}" class="cgroup" data-id="${c.id}">${'<option value="">No group</option>'}${groups.map((g) => `<option value="${g.id}"${g.id === c.group_id ? ' selected' : ''}>${esc(g.name)}</option>`).join('')}</select></td>` : ''}<td class="num">${wa ? `<button class="btn ghost sm" data-act="${c.wa_blocked ? 'wa-unblock' : 'wa-block'}" data-id="${c.id}">${c.wa_blocked ? 'Unblock' : 'Block'}</button>` : ''}<button class="btn ghost sm" data-act="del" data-id="${c.id}" aria-label="Delete ${esc(c.name || c.phone || c.email)}">Delete</button></td></tr>`).join('')}</tbody></table></div>`
      : `<div class="wrap"><div class="empty"><p>No ${wa ? 'WhatsApp' : 'email'} contacts yet. Add one or import a list to get started.</p></div></div>`}`, wa ? 'WhatsApp contacts' : 'Email contacts');
}

function usageMeter(label, u) {
  if (u.limit === 0) return `<div><div class="row" style="justify-content:space-between"><span class="label">${label}</span><span class="muted">Not on your plan</span></div></div>`;
  const unlimited = u.limit == null;
  const pct = unlimited ? 0 : Math.min(100, Math.round((u.used / Math.max(1, u.limit)) * 100));
  const near = !unlimited && pct >= 90;
  return `<div><div class="row" style="justify-content:space-between"><span class="label">${label}</span><span class="muted">${fmt(u.used)}${unlimited ? '' : ` of ${fmt(u.limit)}`}</span></div>
    ${unlimited ? '' : `<div class="progress" role="progressbar" aria-label="${label} used" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" style="margin-top:8px"><i style="width:${pct}%;${near ? 'background:var(--danger)' : ''}"></i></div>`}</div>`;
}

const daysLeft = (ms) => Math.max(0, Math.ceil((ms - Date.now()) / 86400000));
const accessLine = (ms) => (ms > Date.now() ? `Until ${esc(when(ms))} <span class="muted">(${daysLeft(ms)} day${daysLeft(ms) === 1 ? '' : 's'} left)</span>` : 'None');

async function settingsView(msg = '', qs = '') {
  me = (await api('/auth/me')).user;
  const usage = await api('/usage');
  const billingRef = new URLSearchParams(qs ?? '').get('billing');
  let billingMsg = msg;
  if (billingRef) {
    try {
      const r = await api('/billing/verify', { method: 'POST', body: { reference: billingRef } });
      if (r.ok) { me = (await api('/auth/me')).user; billingMsg = alertBox('ok', 'Payment confirmed. Your plan is active.'); }
      else billingMsg = alertBox('warn', `That payment is ${esc(r.status)}, not confirmed. Nothing was charged to your plan.`);
    } catch (e) { billingMsg = alertBox('err', e.message); }
    history.replaceState(null, '', '#/settings');
  }
  const { plans, card_available } = await api('/billing/plans');
  shell('settings', `
    <div class="page-head"><div><h1 class="h1">Settings</h1><p class="muted">Your account and plan.</p></div></div>
    ${billingMsg}
    <section class="card" style="max-width:560px"><h2 class="h3">Your plan</h2>
      <dl class="kv"><dt>Account</dt><dd>${esc(me.email)}</dd><dt>Plan</dt><dd>${esc(me.plan || 'No plan yet')}</dd>${me.plan_price_ngn != null ? `<dt>Price</dt><dd>${me.own_smtp_discount_applied ? `<span style="text-decoration:line-through;opacity:.6">${naira(me.plan_price_ngn)}</span> ${naira(me.discounted_price_ngn)} / month <span class="badge b-success">${me.own_smtp_discount_pct}% off for your own SMTP</span>` : `${naira(me.plan_price_ngn)} / month`}</dd>` : ''}<dt>WhatsApp access</dt><dd>${accessLine(me.whatsapp_until)}</dd><dt>Email access</dt><dd>${accessLine(me.email_until)}</dd></dl>
      ${me.plan_price_ngn != null && !me.own_smtp_discount_applied ? `<p class="hint" style="margin-top:12px">Connect and verify your own SMTP server under Email → Settings to get ${me.own_smtp_discount_pct}% off this plan.</p>` : ''}</section>
    <section class="card" style="max-width:560px"><h2 class="h3">Usage this month</h2>
      <div class="grid" style="gap:16px">${usageMeter('Contacts', usage.contacts)}${usageMeter('WhatsApp messages', usage.whatsapp_monthly)}${usageMeter('Emails', usage.email_monthly)}</div>
      <p class="hint">Message counts reset at the start of each calendar month. Contacts count everyone you've added, whether or not they're opted in.</p></section>
    <section class="card" style="max-width:560px"><h2 class="h3">Subscribe to a plan</h2>
      <p class="muted">Pick a plan and pay directly — no key needed. Your access extends by 30 days (365 for annual) from today.</p>
      ${!card_available ? alertBox('warn', "Card payments aren't set up on this account yet. An administrator needs to add a Paystack secret key.") : ''}
      <div class="wrap" role="region" aria-label="Plans" tabindex="0"><table><thead><tr><th scope="col">Plan</th><th scope="col" class="num">Price</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>${
        plans.map((p) => `<tr><td>${esc(p.name)}<div class="hint">${esc(p.blurb)}</div></td><td class="num">${naira(p.checkout_price_ngn)} / month</td><td class="num">
          <button class="btn sm" type="button" data-act="pay-card" data-plan="${p.id}" ${card_available ? '' : 'disabled'}>Pay with card</button>
          <button class="btn ghost sm" type="button" disabled title="Coming soon">Pay with airtime <span class="badge b-info">Coming soon</span></button>
        </td></tr>`).join('')}</tbody></table></div>
      <div id="billerr"></div></section>
    <form id="redeemf" class="card" style="max-width:560px"><h2 class="h3">Redeem an access key</h2>
      <div class="field"><label for="rc">Access key</label><input id="rc" class="input" required autocomplete="off" placeholder="OUT-XXXX-XXXX-XXXX"><span class="hint">Your key was emailed to you. Each key works once.</span></div>
      <div id="rcerr"></div><button class="btn" type="submit">Redeem key</button></form>`, 'Settings');
}

async function adminView(editing = '', editPlan = null, issued = null, newApiKey = null, onboarded = null) {
  const [{ totals: t, customers }, { admins }, { plans }, { keys }, { keys: apiKeys }] = await Promise.all([api('/admin/overview'), api('/admin/admins'), api('/admin/plans'), api('/admin/keys'), api('/admin/api-keys')]);
  shell('admin', `
    <div class="page-head"><div><h1 class="h1">Admin console</h1><p class="muted">Platform overview and who can administer it.</p></div></div>
    <div id="amsg"></div>
    <div class="grid">
      <div class="card stat"><div class="n">${fmt(t.customers)}</div><div class="l">Customers</div></div>
      <div class="card stat"><div class="n">${fmt(t.campaigns)}</div><div class="l">Campaigns</div></div>
      <div class="card stat"><div class="n">${fmt(t.sent)}</div><div class="l">Messages sent</div><div class="hint">${fmt(t.failed)} failed</div></div>
      <div class="card stat"><div class="n">${fmt(t.contacts)}</div><div class="l">Contacts held</div></div>
    </div>
    <section class="card"><h2 class="h3">Administrators</h2>
      <p class="muted">Anyone who signs in with one of these Google emails sees the admin console. Everyone else is a customer.</p>
      <div class="wrap" role="region" aria-label="Administrators" tabindex="0"><table><thead><tr><th scope="col">Email</th><th scope="col">Added by</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>${
        admins.map((a) => editing === a.email
          ? `<tr><td colspan="3"><form id="editadm" class="row" data-from="${esc(a.email)}"><label class="sr" for="ee">Email</label><input id="ee" class="input" type="email" required value="${esc(a.email)}" style="max-width:340px"><button class="btn sm" type="submit">Save</button><button class="btn secondary sm" type="button" data-act="adm-cancel">Cancel</button></form></td></tr>`
          : `<tr><td>${esc(a.email)}</td><td class="subtle">${esc(a.added_by)}</td><td class="num"><button class="btn ghost sm" data-act="adm-edit" data-email="${esc(a.email)}" aria-label="Edit ${esc(a.email)}">Edit</button><button class="btn ghost sm" data-act="adm-del" data-email="${esc(a.email)}" aria-label="Remove ${esc(a.email)}">Remove</button></td></tr>`).join('')}</tbody></table></div>
      <form id="addadm" class="row" style="align-items:flex-end"><div class="field" style="flex:1;min-width:240px"><label for="na">Add an administrator</label><input id="na" class="input" type="email" required placeholder="name@company.com"></div><button class="btn" type="submit">Add</button></form>
      <div id="adderr"></div>
    </section>
    <section class="card"><h2 class="h3">Sample data</h2>
      <p class="muted">Drop a few obviously-fake contacts into your own account to see the product filled in, then clear them out again. They're marked as sample data and can never receive a real WhatsApp message or email, however they're targeted.</p>
      <div class="row"><button class="btn secondary" type="button" data-act="sample-add">Add sample contacts</button><button class="btn ghost" type="button" data-act="sample-clear">Clear sample data</button></div>
    </section>
    <section class="card"><h2 class="h3">Access keys</h2>
      <p class="muted">Generate a key for a customer and email it to them. They enter it under Settings to start their plan. Each key works once.</p>
      ${issued ? `<div class="alert ok" role="status">${ICON.check}<div><p>${issued.length} ${issued.length === 1 ? 'key' : 'keys'} generated. Copy them now, they are not shown again.</p><ul class="plist" style="margin-top:8px">${issued.map((k) => `<li><code>${esc(k.code)}</code>${k.email ? `<span class="muted">${esc(k.email)}: ${k.emailed ? 'emailed' : 'not emailed' + (k.error ? ' (' + esc(k.error) + ')' : '')}</span>` : ''}</li>`).join('')}</ul></div></div>` : ''}
      <form id="keyf" style="display:grid;gap:16px">
        <div class="two"><div class="field"><label for="kp">Plan</label><select id="kp"><option value="">No plan change</option>${plans.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></div>
        <div class="field"><label for="kd">Days of access</label><input id="kd" class="input" type="number" min="1" max="3650" required value="30"></div></div>
        <div class="field"><label for="ke">Customer emails, one per line or separated by commas</label><textarea id="ke" placeholder="folake@example.com"></textarea><span class="hint">Leave empty to generate unassigned keys instead.</span></div>
        <fieldset class="field" style="border:0;padding:0;margin:0"><legend class="label" style="margin-bottom:6px">Access to</legend><div class="row"><label class="check"><input id="kw" type="checkbox" checked><span>WhatsApp</span></label><label class="check"><input id="kem" type="checkbox" checked><span>Email</span></label></div></fieldset>
        <div class="row"><label class="check"><input id="ks" type="checkbox" checked><span>Email each key to its customer</span></label>
        <div class="field" style="width:120px"><label for="kc">Keys if no emails</label><input id="kc" class="input" type="number" min="1" max="50" value="1"></div></div>
        <div id="kerr"></div><div class="row"><button class="btn" type="submit">Generate keys</button></div></form>
      <details style="margin-top:4px"><summary style="cursor:pointer;font-weight:700">Or import keys you made with your own key generator</summary>
      <form id="keyimpf" style="display:grid;gap:16px;margin-top:12px">
        <p class="muted">Already generated keys with your own tool? Paste the codes here. Outreachly stores them as-is and hands them out, it does not check or recreate them.</p>
        <div class="two"><div class="field"><label for="kip">Plan</label><select id="kip"><option value="">No plan change</option>${plans.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></div>
        <div class="field"><label for="kid">Days of access</label><input id="kid" class="input" type="number" min="1" max="3650" required value="30"></div></div>
        <div class="field"><label for="kic">Key codes, one per line (or upload a .txt file below)</label><textarea id="kic" placeholder="WAS-XXXX-XXXX-XXXX"></textarea></div>
        <div class="field"><label for="kif">Upload a .txt file of codes (optional)</label><input id="kif" type="file" accept=".txt,text/plain"></div>
        <div class="field"><label for="kie">Customer emails to assign, in the same order, one per line (optional)</label><textarea id="kie" placeholder="Leave empty to import as unassigned"></textarea></div>
        <fieldset class="field" style="border:0;padding:0;margin:0"><legend class="label" style="margin-bottom:6px">Access to</legend><div class="row"><label class="check"><input id="kiw" type="checkbox" checked><span>WhatsApp</span></label><label class="check"><input id="kiem" type="checkbox" checked><span>Email</span></label></div></fieldset>
        <div id="kierr"></div><div class="row"><button class="btn secondary" type="submit">Import keys</button></div></form></details>
      ${keys.length ? `<div class="wrap" role="region" aria-label="Access keys" tabindex="0"><table><thead><tr><th scope="col">Key</th><th scope="col">Source</th><th scope="col">Customer</th><th scope="col">Plan</th><th scope="col">Access</th><th scope="col" class="num">Days</th><th scope="col">Status</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>${
        keys.map((k) => `<tr><td><code>OUT-····-····-${esc(k.hint)}</code></td><td>${k.source === 'imported' ? '<span class="badge b-info">Imported</span>' : '<span class="muted">Generated</span>'}</td><td>${esc(k.email || 'Unassigned')}${k.email ? `<div class="hint">${k.emailed_at ? 'Emailed' : k.email_error ? 'Email failed' : 'Not emailed'}</div>` : ''}</td><td>${esc(k.plan || 'None')}</td><td>${k.channels.split(',').map((c) => c === 'whatsapp' ? 'WhatsApp' : 'Email').join(' + ')}</td><td class="num">${fmt(k.days)}</td><td>${k.status === 'redeemed' ? '<span class="badge b-success">' + ICON.check + ' Redeemed</span>' : k.status === 'revoked' ? '<span class="badge b-danger">' + ICON.alert + ' Revoked</span>' : '<span class="badge b-info">' + ICON.clock + ' Unused</span>'}</td><td class="num">${k.status === 'unused' ? `<button class="btn ghost sm" data-act="key-revoke" data-id="${k.id}" aria-label="Revoke key ending ${esc(k.hint)}">Revoke</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}
    </section>
    <section class="card"><h2 class="h3">Plans and pricing</h2>
      <p class="muted">Shown on the landing page when active. Prices are in naira.</p>
      <div class="wrap" role="region" aria-label="Plans" tabindex="0"><table><thead><tr><th scope="col">Plan</th><th scope="col" class="num">Monthly</th><th scope="col" class="num">Annual</th><th scope="col">Status</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>${
        plans.map((p) => `<tr><td>${esc(p.name)}${p.popular ? ' <span class="badge b-info">Popular</span>' : ''}</td><td class="num">${p.custom ? 'Custom' : naira(p.price_ngn)}</td><td class="num">${p.custom ? 'Custom' : p.annual_price_ngn == null ? 'None' : naira(p.annual_price_ngn)}</td><td>${p.active ? '<span class="badge b-success">' + ICON.check + ' Shown</span>' : '<span class="badge b-warning">' + ICON.pause + ' Hidden</span>'}</td><td class="num"><button class="btn ghost sm" data-act="plan-edit" data-id="${p.id}" aria-label="Edit ${esc(p.name)}">Edit</button><button class="btn ghost sm" data-act="plan-del" data-id="${p.id}" aria-label="Delete ${esc(p.name)}">Delete</button></td></tr>`).join('') || '<tr><td colspan="5" class="subtle">No plans yet.</td></tr>'}</tbody></table></div>
      <form id="planf" ${editPlan ? `data-id="${editPlan.id}"` : ''} style="display:grid;gap:16px"><h3 class="h3">${editPlan ? 'Edit ' + esc(editPlan.name) : 'Add a plan'}</h3>
        <div class="two"><div class="field"><label for="pn">Name</label><input id="pn" class="input" required maxlength="40" value="${esc(editPlan?.name)}"></div>
        <div class="field"><label for="pp">Monthly price in naira</label><input id="pp" class="input" type="number" min="0" step="1" required value="${esc(editPlan?.price_ngn)}"></div></div>
        <div class="two"><div class="field"><label for="pb">Short description</label><input id="pb" class="input" maxlength="120" value="${esc(editPlan?.blurb)}"></div>
        <div class="field"><label for="pa">Annual price in naira</label><input id="pa" class="input" type="number" min="0" step="1" value="${esc(editPlan?.annual_price_ngn ?? '')}"></div></div>
        <div class="field"><label for="pf">Features, one per line</label><textarea id="pf">${esc((editPlan?.features ?? []).join('\n'))}</textarea></div>
        <div class="row"><label class="check"><input id="pcu" type="checkbox"${editPlan?.custom ? ' checked' : ''}><span>Custom pricing (no price shown)</span></label><label class="check"><input id="ppop" type="checkbox"${editPlan?.popular ? ' checked' : ''}><span>Most popular</span></label><label class="check"><input id="pact" type="checkbox"${editPlan && !editPlan.active ? '' : ' checked'}><span>Show on landing page</span></label>
        <div class="field" style="width:96px"><label for="ps">Order</label><input id="ps" class="input" type="number" min="0" max="99" value="${esc(editPlan?.sort ?? plans.length + 1)}"></div></div>
        <div class="row"><button class="btn" type="submit">${editPlan ? 'Save plan' : 'Add plan'}</button>${editPlan ? '<button class="btn secondary" type="button" data-act="plan-cancel">Cancel</button>' : ''}</div>
        <div id="perr"></div></form>
    </section>
    <section class="card"><h2 class="h3">Developer API keys</h2>
      <p class="muted">Give an outside system (a customer's e-commerce store, another one of your products, a Zapier-style automation) its own key to call Outreachly's sending API directly, without a human signing in. Each key is tied to one customer account and uses that account's SMTP sender and quota.</p>
      ${newApiKey ? `<div class="alert ok" role="status">${ICON.check}<div><p><strong>${esc(newApiKey.label)}</strong> created for ${esc(newApiKey.customer_email)}. Copy this now, it is not shown again:</p>
        <p style="margin-top:8px"><code style="word-break:break-all">${esc(newApiKey.key)}</code></p>
        <p class="hint" style="margin-top:8px">Give the developer this key plus the endpoint below. Example call:</p>
        <pre style="white-space:pre-wrap;word-break:break-all;background:#0001;padding:10px;border-radius:8px;margin-top:6px">curl -X POST ${esc(location.origin)}/api/v1/public/email/send \\
  -H "x-api-key: ${esc(newApiKey.key)}" -H "Content-Type: application/json" \\
  -d '{"to":"customer@example.com","subject":"Welcome","text":"Hello from our app"}'</pre>
        <button class="btn secondary sm" type="button" id="dlkey" style="margin-top:8px">Download these instructions</button></div></div>` : ''}
      <form id="apikeyf" style="display:grid;gap:16px">
        <div class="two"><div class="field"><label for="akl">Label</label><input id="akl" class="input" maxlength="80" placeholder="OneForm integration"></div>
        <div class="field"><label for="ake">Customer email this key belongs to</label><input id="ake" class="input" type="email" required placeholder="folake@example.com"></div></div>
        <div id="akerr"></div><div class="row"><button class="btn" type="submit">Generate API key</button></div></form>
      ${apiKeys.length ? `<div class="wrap" role="region" aria-label="Developer API keys" tabindex="0"><table><thead><tr><th scope="col">Label</th><th scope="col">Key</th><th scope="col">Customer</th><th scope="col">Status</th><th scope="col">Last used</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>${
        apiKeys.map((k) => `<tr><td>${esc(k.label)}</td><td><code>out_live_····${esc(k.hint)}</code></td><td>${esc(k.customer_email)}</td><td>${k.status === 'active' ? '<span class="badge b-success">' + ICON.check + ' Active</span>' : '<span class="badge b-danger">' + ICON.alert + ' Revoked</span>'}</td><td class="subtle">${k.last_used_at ? new Date(k.last_used_at).toLocaleDateString('en-NG') : 'Never'}</td><td class="num">${k.status === 'active' ? `<button class="btn ghost sm" data-act="apikey-revoke" data-id="${k.id}" aria-label="Revoke ${esc(k.label)}">Revoke</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="subtle">No developer API keys yet.</p>'}
    </section>
    <section class="card"><h2 class="h3">Onboard a customer</h2>
      <p class="muted">Switch on a customer's plan and channel access right away — no key to generate, nothing for them to redeem. They just sign in with the Google email you enter here.</p>
      ${onboarded ? `<div class="alert ok" role="status">${ICON.check}<div><p>${onboarded.created ? 'Account created' : 'Existing account updated'} for ${esc(onboarded.email)}${onboarded.plan ? ` on the ${esc(onboarded.plan)} plan` : ''}.</p><p style="margin-top:8px">Tell them: sign in at <code>${esc(location.origin)}/#/signin</code> with <code>${esc(onboarded.email)}</code> — their access is already active.</p></div></div>` : ''}
      <form id="onboardc" style="display:grid;gap:16px">
        <div class="two"><div class="field"><label for="oce">Customer's Google email</label><input id="oce" class="input" type="email" required placeholder="folake@example.com"></div>
        <div class="field"><label for="ocn">Name (optional)</label><input id="ocn" class="input" maxlength="120" placeholder="Folake Ade"></div></div>
        <div class="two"><div class="field"><label for="ocp">Plan</label><select id="ocp"><option value="">No plan</option>${plans.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></div>
        <div class="field"><label for="ocd">Days of access</label><input id="ocd" class="input" type="number" min="1" max="3650" required value="30"></div></div>
        <fieldset class="field" style="border:0;padding:0;margin:0"><legend class="label" style="margin-bottom:6px">Access to</legend><div class="row"><label class="check"><input id="ocw" type="checkbox" checked><span>WhatsApp</span></label><label class="check"><input id="ocem" type="checkbox" checked><span>Email</span></label></div></fieldset>
        <div id="ocerr"></div><div class="row"><button class="btn" type="submit">Add customer</button></div></form>
    </section>
    <section><h2 class="h3" style="margin-bottom:16px">Customers</h2>${customers.length ? `<div class="wrap" role="region" aria-label="Customers" tabindex="0"><table><thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Phone</th><th scope="col">Business</th><th scope="col" class="num">Contacts</th><th scope="col" class="num">Campaigns</th><th scope="col" class="num">Sent</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>${
      customers.map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(c.email)}</td><td>${esc(c.phone || '\u2014')}</td><td>${esc(c.business_name || '\u2014')}</td><td class="num">${fmt(c.contacts)}</td><td class="num">${fmt(c.campaigns)}</td><td class="num">${fmt(c.sent)}</td><td class="num"><button class="btn ghost sm" data-act="view-as" data-id="${c.id}">View as</button> <button class="btn ghost sm" data-act="customer-del" data-id="${c.id}" data-email="${esc(c.email)}" aria-label="Delete ${esc(c.email)}">Delete</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="wrap"><div class="empty"><p>No customers have signed in yet.</p></div></div>'}</section>`, 'Admin console');
  const extra = await EM.adminHtml();
  if (extra) $('#main').insertAdjacentHTML('beforeend', extra);
}

/* ---------- routing ---------- */
async function render() {
  if (!token) return location.hash === '#/signin' ? loginView() : landingView();
  try {
    if (!me) me = (await api('/auth/me')).user;
    if (me.needs_profile) { await completeProfileView(); $('#main')?.focus({ preventScroll: true }); return; }
    const [path, qs] = location.hash.replace(/^#\//, '').split('?');
    const [r, id, sub] = path.split('/');
    const preGroup = new URLSearchParams(qs ?? '').get('group') ?? '';
    if (r === 'email') await EM.route(path.split('/'), qs);
    else if (r === 'new' && id === 'email') location.hash = '#/email/new';
    else if (r === 'whatsapp' && id === 'groups') await groupsView(new URLSearchParams(qs ?? '').get('edit') ?? '');
    else if (r === 'whatsapp' && id === 'auto-reply') await autoReplyView();
    else if (r === 'whatsapp') await channelView(r);
    else if (r === 'new' && (id === 'whatsapp' || id === 'email')) await newView(id, preGroup);
    else if (r === 'campaign' && /^\d+$/.test(id ?? '') && sub === 'edit') await editView(id);
    else if (r === 'campaign' && /^\d+$/.test(id ?? '')) await campaignView(id);
    else if (r === 'contacts') await contactsView(id === 'email' ? 'email' : 'whatsapp');
    else if (r === 'settings') await settingsView('', qs);
    else if ((r === 'admin' || !r) && me.role === 'admin') await adminView();
    else await dashboardView();
    $('#main')?.focus({ preventScroll: true });
  } catch (e) {
    if (!token) return;
    shell('', alertBox('err', e.message), 'Error');
  }
}
addEventListener('hashchange', () => { render(); });

/* ---------- events ---------- */
async function startSession(r) {
  token = r.token; me = r.user;
  try { localStorage.setItem('outreachly-token', token); } catch { /* ignore */ }
  location.hash = me.role === 'admin' ? '#/admin' : '#/dashboard';
  await render();
}
const val = (id) => $('#' + id)?.value ?? '';
const showErr = (id, e) => { $('#' + id).innerHTML = alertBox('err', e.message); };
document.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (ev.target.dataset.emForm) return;
  const f = ev.target.id;
  const btn = ev.target.querySelector('button[type=submit]'); if (btn) btn.disabled = true;
  try {
    if (f === 'login') {
      const r = await api('/auth/dev-login', { method: 'POST', body: { email: val('le'), name: val('ln') } });
      await startSession(r);
    } else if (f === 'newc' || f === 'editc') {
      const channel = ev.target.dataset.channel ?? 'whatsapp';
      const body = { channel, name: val('cn'), body: val('cb'), group_id: val('cg') || null };
      if (channel === 'email') body.subject = val('cs');
      else { body.template = val('ct'); body.use_name = $('#cu').checked; body.variants = val('cvar'); body.media_url = val('cmu') || null; body.media_type = val('cmt'); body.media_caption = val('cmc') || null; body.poll_options = val('cpoll'); }
      if (f === 'newc') { const r = await api('/campaigns', { method: 'POST', body }); location.hash = '#/campaign/' + r.id; }
      else { await api('/campaigns/' + ev.target.dataset.id, { method: 'PUT', body }); location.hash = '#/campaign/' + ev.target.dataset.id; }
    } else if (f === 'blocklistf') {
      const r = await api('/contacts/block-list', { method: 'POST', body: { numbers: val('blnums') } });
      await contactsView('whatsapp'); say(`${r.blocked} of ${r.total} numbers blocked from WhatsApp`);
    } else if (f === 'addadm') {
      await api('/admin/admins', { method: 'POST', body: { email: val('na') } });
      await adminView(); say('Administrator added');
    } else if (f === 'onboardc') {
      const channels = [$('#ocw').checked && 'whatsapp', $('#ocem').checked && 'email'].filter(Boolean);
      const r = await api('/admin/customers', { method: 'POST', body: { email: val('oce'), name: val('ocn'), plan_id: val('ocp') || null, days: Number(val('ocd')), channels } });
      await adminView('', null, null, null, r); say(r.created ? 'Customer added' : 'Customer updated');
    } else if (f === 'editadm') {
      await api('/admin/admins/' + encodeURIComponent(ev.target.dataset.from), { method: 'PUT', body: { email: val('ee') } });
      await adminView(); say('Administrator updated');
    } else if (f === 'planf') {
      const body = { name: val('pn'), price_ngn: Number(val('pp')), blurb: val('pb'), annual_price_ngn: val('pa'), custom: $('#pcu').checked, features: val('pf'), popular: $('#ppop').checked, active: $('#pact').checked, sort: Number(val('ps')) };
      const id = ev.target.dataset.id;
      await api(id ? '/admin/plans/' + id : '/admin/plans', { method: id ? 'PUT' : 'POST', body });
      await adminView(); say(id ? 'Plan saved' : 'Plan added');
    } else if (f === 'keyf') {
      const emails = val('ke').trim();
      const r = await api('/admin/keys', { method: 'POST', body: { plan_id: val('kp') || null, days: Number(val('kd')), emails, send: $('#ks').checked, count: Number(val('kc')), channels: [$('#kw').checked && 'whatsapp', $('#kem').checked && 'email'].filter(Boolean) } });
      await adminView('', null, r.issued); say('Keys generated');
    } else if (f === 'apikeyf') {
      const r = await api('/admin/api-keys', { method: 'POST', body: { label: val('akl'), email: val('ake') } });
      await adminView('', null, null, r); say('API key generated');
    } else if (f === 'keyimpf') {
      let codes = val('kic').trim();
      const file = $('#kif').files[0];
      if (file) codes = (codes ? codes + '\n' : '') + await file.text();
      const r = await api('/admin/keys/import', { method: 'POST', body: { codes, emails: val('kie').trim(), plan_id: val('kip') || null, days: Number(val('kid')), channels: [$('#kiw').checked && 'whatsapp', $('#kiem').checked && 'email'].filter(Boolean) } });
      await adminView(); say(`${r.added} key${r.added === 1 ? '' : 's'} imported${r.duplicates ? `, ${r.duplicates} already existed` : ''}`);
    } else if (f === 'redeemf') {
      const r = await api('/keys/redeem', { method: 'POST', body: { code: val('rc') } });
      me = r.user; await settingsView(alertBox('ok', 'Key redeemed. Your plan is active.')); say('Key redeemed');
    } else if (f === 'groupf') {
      await api('/groups', { method: 'POST', body: { name: val('gn') } }); await groupsView(); say('Group created');
    } else if (f === 'membersf') {
      const ids = [...document.querySelectorAll('.mem:checked')].map((x) => Number(x.value));
      await api('/groups/' + ev.target.dataset.id + '/members', { method: 'PUT', body: { contact_ids: ids } });
      location.hash = '#/whatsapp/groups'; await groupsView(); say(`${ids.length} contact${ids.length === 1 ? '' : 's'} in this group now`);
    } else if (f === 'rulef') {
      await api('/auto-replies', { method: 'POST', body: { keyword: val('rk'), reply: val('rr') } }); await autoReplyView(); say('Rule added');
    } else if (f === 'addc') {
      const channel = ev.target.dataset.channel ?? 'whatsapp';
      const phone = channel === 'whatsapp' ? withDialCode(val('ap'), val('apc')) : null;
      const email = channel === 'email' ? val('ae') : null;
      await api('/contacts', { method: 'POST', body: { channel, name: val('an'), phone, email, opted_in: $('#ao').checked, group_id: val('ag') || null } });
      await contactsView(channel); say('Contact added');
    } else if (f === 'profilef') {
      await api('/profile', { method: 'PUT', body: { phone: val('pfp'), business_name: val('pfb') } });
      me.needs_profile = false; await render();
    } else if (f === 'impc') {
      const channel = ev.target.dataset.channel ?? 'whatsapp';
      const r = await api('/contacts/import', { method: 'POST', body: { channel, csv: val('ic'), consent: $('#icon').checked, group_id: val('ig') || null } });
      await contactsView(channel); say(`${r.added} contacts added`);
      $('#main').insertAdjacentHTML('afterbegin', alertBox('ok', `${r.added} added, ${r.duplicates} already existed, ${r.invalid} skipped as invalid.`));
    }
  } catch (e) {
    const target = { login: 'lerr', newc: 'cerr', editc: 'cerr', blocklistf: 'blerr', addc: 'aerr', groupf: 'gerr', keyf: 'kerr', keyimpf: 'kierr', apikeyf: 'akerr', redeemf: 'rcerr', rulef: 'rerr', impc: 'ierr', addadm: 'adderr', editadm: 'amsg', planf: 'perr', onboardc: 'ocerr', membersf: 'memerr', profilef: 'pferr' }[f];
    if (target) showErr(target, e);
    if (btn) btn.disabled = false;
  }
});

document.addEventListener('click', async (ev) => {
  const t = ev.target.closest('button, a');
  if (!t) return;
  if (t.id === 'out') return signOut();
  if (t.id === 'back-to-admin') {
    let back = null;
    try { back = JSON.parse(sessionStorage.getItem('outreachly-admin-back') || 'null'); } catch { /* ignore */ }
    if (!back) return;
    try { sessionStorage.removeItem('outreachly-admin-back'); } catch { /* ignore */ }
    token = back.token; me = back.me;
    try { localStorage.setItem('outreachly-token', token); } catch { /* ignore */ }
    location.hash = '#/admin'; await render();
    return;
  }
  if (t.id === 'google') {
    t.disabled = true;
    try { const idToken = await googleSignIn(window.__google); await startSession(await api('/auth/google', { method: 'POST', body: { idToken } })); }
    catch (e) { t.disabled = false; $('#lerr').innerHTML = alertBox('err', e.message || 'Google sign-in did not complete. Try again.'); }
    return;
  }
  if (t.dataset.bill) { billing = t.dataset.bill; document.querySelectorAll('[data-bill]').forEach((b) => b.setAttribute('aria-pressed', b === t)); $('#plans').innerHTML = plansHtml(); return; }
  if (t.id === 'menu') { const s = $('#side'); const open = s.classList.toggle('open'); t.setAttribute('aria-expanded', open); return; }
  if (t.id === 'dlkey') {
    const txt = t.closest('.alert')?.querySelector('pre')?.textContent ?? '';
    const blob = new Blob([txt], { type: 'text/plain' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'outreachly-api-key.txt'; a.click();
    URL.revokeObjectURL(a.href);
    return;
  }
  if (t.id === 'launch-ask') {
    $('#launch-box').hidden = false; $('#launch-box button')?.focus();
    const sched = $('#csched')?.value, txt = $('#launch-box-text');
    txt.textContent = sched ? `This schedules sending for ${new Date(sched).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })}. You can cancel the schedule any time before then.` : txt.dataset.default;
    return;
  }
  if (t.id === 'launch-cancel') { $('#launch-box').hidden = true; return; }
  if (t.classList.contains('nav')) $('#side')?.classList.remove('open');
  const act = t.dataset.act; if (!act) return;
  t.disabled = true;
  try {
    if (act === 'launch') {
      const sched = $('#csched')?.value;
      const r = await api(`/campaigns/${t.dataset.id}/launch`, { method: 'POST', body: sched ? { scheduled_at: new Date(sched).getTime() } : {} });
      say(r.scheduled_at ? 'Campaign scheduled' : `${r.queued} messages queued`);
      await campaignView(t.dataset.id);
    } else if (act === 'cancel-schedule') { await api(`/campaigns/${t.dataset.id}/cancel-schedule`, { method: 'POST' }); say('Schedule cancelled'); await campaignView(t.dataset.id); }
    else if (act === 'pause' || act === 'resume') { await api(`/campaigns/${t.dataset.id}/${act}`, { method: 'POST' }); say(act === 'pause' ? 'Campaign paused' : 'Campaign resumed'); await campaignView(t.dataset.id); }
    else if (act === 'wa-block' || act === 'wa-unblock') { await api(`/contacts/${t.dataset.id}/block`, { method: 'PUT', body: { blocked: act === 'wa-block' } }); await contactsView('whatsapp'); say(act === 'wa-block' ? 'Blocked from WhatsApp' : 'Unblocked'); }
    else if (act === 'adm-edit') { await adminView(t.dataset.email); $('#ee')?.focus(); }
    else if (act === 'plan-edit') { const { plans } = await api('/admin/plans'); await adminView('', plans.find((p) => String(p.id) === t.dataset.id)); $('#pn')?.focus(); }
    else if (act === 'plan-cancel') { await adminView(); }
    else if (act === 'plan-del') { await api('/admin/plans/' + t.dataset.id, { method: 'DELETE' }); await adminView(); say('Plan deleted'); }
    else if (act === 'grp-del') { await api('/groups/' + t.dataset.id, { method: 'DELETE' }); await groupsView(); say('Group deleted'); }
    else if (act === 'rule-del') { await api('/auto-replies/' + t.dataset.id, { method: 'DELETE' }); await autoReplyView(); say('Rule deleted'); }
    else if (act === 'rule-toggle') { await api('/auto-replies/' + t.dataset.id, { method: 'PUT', body: { active: t.dataset.on === '1' } }); await autoReplyView(); }
    else if (act === 'key-revoke') { await api('/admin/keys/' + t.dataset.id, { method: 'DELETE' }); await adminView(); say('Key revoked'); }
    else if (act === 'apikey-revoke') { await api('/admin/api-keys/' + t.dataset.id, { method: 'DELETE' }); await adminView(); say('API key revoked'); }
    else if (act === 'adm-cancel') { await adminView(); }
    else if (act === 'adm-del') { await api('/admin/admins/' + encodeURIComponent(t.dataset.email), { method: 'DELETE' }); await adminView(); say('Administrator removed'); }
    else if (act === 'sample-add') { const r = await api('/admin/sample-data', { method: 'POST' }); await adminView(); say(r.added ? `${r.added} sample contacts added` : 'Sample contacts were already there'); }
    else if (act === 'sample-clear') { const r = await api('/admin/sample-data', { method: 'DELETE' }); await adminView(); say(r.removed ? `${r.removed} sample contacts cleared` : 'No sample data to clear'); }
    else if (act === 'del') { await api('/contacts/' + t.dataset.id, { method: 'DELETE' }); await contactsView(contactsChannel); say('Contact deleted'); }
    else if (act === 'pay-card') {
      t.disabled = true;
      try {
        const r = await api('/billing/checkout', { method: 'POST', body: { plan_id: t.dataset.plan, period: 'month', method: 'card' } });
        location.href = r.authorization_url;
      } catch (e) { $('#billerr').innerHTML = alertBox('err', e.message); t.disabled = false; }
    }
    else if (act === 'view-as') {
      const r = await api('/admin/customers/' + t.dataset.id + '/view-as', { method: 'POST' });
      try { sessionStorage.setItem('outreachly-admin-back', JSON.stringify({ token, me })); } catch { /* ignore */ }
      token = r.token; me = r.user;
      try { localStorage.setItem('outreachly-token', token); } catch { /* ignore */ }
      location.hash = '#/dashboard'; await render();
    }
    else if (act === 'customer-del') {
      $('#amsg').innerHTML = `<div class="alert warn">${ICON.alert}<div style="display:grid;gap:12px"><p>Permanently delete <strong>${esc(t.dataset.email)}</strong>? This removes their contacts, campaigns and message history. This cannot be undone.</p><div class="row"><button class="btn" data-act="customer-del-confirm" data-id="${t.dataset.id}">Delete permanently</button><button class="btn secondary" data-act="customer-del-cancel">Cancel</button></div></div></div>`;
      t.disabled = false; return;
    }
    else if (act === 'customer-del-confirm') { await api('/admin/customers/' + t.dataset.id, { method: 'DELETE' }); await adminView(); say('Customer account deleted'); }
    else if (act === 'customer-del-cancel') { await adminView(); }
  } catch (e) { t.disabled = false; const box = $('#cmsg') ?? $('#amsg') ?? $('#main'); box.insertAdjacentHTML('afterbegin', alertBox('err', e.message)); }
});
document.addEventListener('change', async (ev) => {
  if (ev.target.classList?.contains('cgroup')) { try { await api(`/contacts/${ev.target.dataset.id}/group`, { method: 'PUT', body: { group_id: ev.target.value || null } }); say('Group updated'); } catch (e) { $('#main').insertAdjacentHTML('afterbegin', alertBox('err', e.message)); } return; }
  if (ev.target.id !== 'icf') return;
  const f = ev.target.files?.[0]; const out = $('#icfs'); if (!f) return;
  if (f.size > 2_000_000) { out.textContent = 'That file is larger than 2 MB. Split it into smaller files.'; ev.target.value = ''; return; }
  const text = await f.text();
  $('#ic').value = text;
  const rows = text.split(/\r?\n/).filter((l) => l.trim()).length - (/^\s*name\s*,/i.test(text) ? 1 : 0);
  out.textContent = `${f.name}: ${rows} row${rows === 1 ? '' : 's'} ready. Confirm consent below, then import.`;
});
addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#side')?.classList.remove('open'); });

const EM = initEmail({ $, esc, ICON, api, shell, say, alertBox, fmt, when, plural, naira, getMe: () => me, refreshAdmin: () => adminView() });

render();
