// Email module screens. Receives the shared helpers from app.js so it does not duplicate them.
import { renderBlocks, defaultBlock, BLOCK_TYPES, FONTS } from './email-blocks.js';

export function initEmail(h) {
  const { $, esc, ICON, api, shell, say, alertBox, fmt, when, plural, naira, getMe } = h;
  const TABS = [['', 'Overview'], ['campaigns', 'Campaigns'], ['templates', 'Templates'], ['smtp', 'Sending'], ['segments', 'Segments'], ['verify', 'Verification'], ['deliverability', 'Deliverability'], ['suppressions', 'Suppressed'], ['settings', 'Settings']];
  const tabs = (a) => `<nav class="tabs" aria-label="Email sections">${TABS.map(([k, l]) => `<a href="#/email${k ? '/' + k : ''}" ${a === k ? 'aria-current="page"' : ''}>${l}</a>`).join('')}</nav>`;
  const page = (active, title, sub, actions, inner) => shell('email', `<div class="page-head"><div><h1 class="h1">${title}</h1>${sub ? `<p class="muted">${sub}</p>` : ''}</div><div class="row">${actions ?? ''}</div></div>${tabs(active)}<div id="emsg"></div>${inner}`, title);
  const B = (cls, label, attrs = '') => `<button class="btn ${cls}" ${attrs}>${label}</button>`;
  const pct = (v) => (v == null ? 'None yet' : v + '%');
  const STAT = {
    draft: ['info', 'clock', 'Draft'], scheduled: ['info', 'clock', 'Scheduled'], sending: ['info', 'send', 'Sending'], paused: ['warning', 'pause', 'Paused'], completed: ['success', 'check', 'Completed'],
    failed: ['danger', 'alert', 'Failed'], cancelled: ['warning', 'pause', 'Cancelled'], queued: ['info', 'clock', 'Queued'], sent: ['success', 'check', 'Accepted'], delivered: ['success', 'check', 'Delivered'],
    bounced: ['danger', 'alert', 'Bounced'], skipped: ['warning', 'pause', 'Skipped'], held: ['info', 'clock', 'Held for winner'], active: ['success', 'check', 'Active'], testing: ['info', 'clock', 'Needs test'],
    auth_error: ['danger', 'alert', 'Login failed'], restricted: ['danger', 'alert', 'Provider restricted'], unavailable: ['warning', 'pause', 'Unavailable'], disabled: ['warning', 'pause', 'Disabled'],
    pass: ['success', 'check', 'Pass'], warning: ['warning', 'alert', 'Needs attention'], missing: ['danger', 'alert', 'Missing'], unchecked: ['info', 'clock', 'Not checked'],
    valid: ['success', 'check', 'Valid'], invalid: ['danger', 'alert', 'Invalid'], risky: ['warning', 'alert', 'Risky'], disposable: ['warning', 'alert', 'Disposable'], role: ['info', 'clock', 'Role-based'], unknown: ['info', 'clock', 'Unknown'],
  };
  const badge = (s) => { const [t, i, l] = STAT[s] ?? ['info', 'clock', s]; return `<span class="badge b-${t}">${ICON[i]} ${esc(l)}</span>`; };
  const say2 = (kind, msg) => { const b = $('#emsg'); if (b) b.innerHTML = alertBox(kind, msg); };
  const dur = (s) => (s < 90 ? `${s} seconds` : s < 5400 ? `${Math.round(s / 60)} minutes` : s < 172800 ? `${Math.round(s / 3600)} hours` : `${Math.round(s / 86400)} days`);
  const download = async (path, name) => {
    const r = await fetch('/api/v1' + path, { headers: { authorization: 'Bearer ' + localStorage.getItem('outreachly-token') } });
    const url = URL.createObjectURL(await r.blob()); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const lineChart = (rows, keys, label) => {
    const W = 720, H = 180, P = 28, max = Math.max(1, ...rows.flatMap((r) => keys.map((k) => r[k.key])));
    const x = (i) => P + (rows.length > 1 ? (i * (W - P * 2)) / (rows.length - 1) : 0), y = (v) => H - P - (v / max) * (H - P * 2);
    const path = (k) => rows.map((r, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(r[k.key]).toFixed(1)}`).join('');
    return `<figure style="margin:0"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}. ${esc(keys.map((k) => `${k.name}: ${rows.reduce((n, r) => n + r[k.key], 0)}`).join(', '))}" style="width:100%;height:auto;max-height:220px">
      <line x1="${P}" y1="${H - P}" x2="${W - P}" y2="${H - P}" stroke="var(--border)"/><text x="${P}" y="14" font-size="11" fill="var(--text-subtle)">${max}</text>
      ${keys.map((k) => `<path d="${path(k)}" fill="none" stroke="${k.color}" stroke-width="2.5" stroke-linejoin="round"/>`).join('')}
      <text x="${P}" y="${H - 8}" font-size="11" fill="var(--text-subtle)">${esc(rows[0]?.day ?? '')}</text><text x="${W - P}" y="${H - 8}" font-size="11" text-anchor="end" fill="var(--text-subtle)">${esc(rows.at(-1)?.day ?? '')}</text></svg>
      <figcaption class="row" style="gap:16px;margin-top:6px">${keys.map((k) => `<span class="hint"><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${k.color};margin-right:6px"></i>${esc(k.name)}</span>`).join('')}</figcaption></figure>`;
  };
  const COLORS = { sent: 'var(--primary)', opens: 'var(--accent)', clicks: 'var(--success)', bounces: 'var(--danger)' };

  /* ---------- overview ---------- */
  async function overview(range = '30') {
    const [o, n] = await Promise.all([api('/email/analytics/overview?range=' + range), api('/email/notifications')]);
    const t = o.totals;
    const stat = (v, l, hint = '') => `<div class="card stat"><div class="n">${v}</div><div class="l">${l}</div>${hint ? `<div class="hint">${hint}</div>` : ''}</div>`;
    page('', 'Email', 'Campaigns, sending servers and deliverability in one place.',
      `<select id="em-range" aria-label="Date range" style="width:auto">${[['today', 'Today'], ['yesterday', 'Yesterday'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days']].map(([v, l]) => `<option value="${v}"${v === range ? ' selected' : ''}>${l}</option>`).join('')}</select>
       <a class="btn" href="#/email/new">${ICON.send} Create campaign</a>`,
      `${!t.smtp_total ? `<div class="alert info">${ICON.mail}<div style="display:grid;gap:8px"><p>No sending set up yet. Turn on Outreachly sending or connect your own SMTP server to start creating campaigns.</p><a class="btn sm" href="#/email/smtp">Set up sending</a></div></div>` : ''}
       ${n.unread ? `<div class="alert warn">${ICON.alert}<div style="display:grid;gap:6px"><p><strong>${plural(n.unread, 'new notice', 'new notices')}</strong></p>${n.notifications.filter((x) => !x.is_read).slice(0, 4).map((x) => `<p>${esc(x.message)}${x.link ? ` <a href="${esc(x.link)}">Open</a>` : ''}</p>`).join('')}<div>${B('sm secondary', 'Mark as read', 'data-em="notif-read"')}</div></div></div>` : ''}
       <div class="grid">
         ${stat(fmt(t.contacts), 'Email contacts', 'Opted in and not suppressed')}${stat(fmt(t.sent), 'Emails sent', 'Accepted by the SMTP server')}${stat(fmt(t.delivered), 'Delivered', t.delivered ? 'Confirmed by provider events' : 'Needs provider webhooks')}
         ${stat(fmt(t.opens), 'Opens', pct(o.rates.open) + ' estimate')}${stat(fmt(t.clicks), 'Clicks', pct(o.rates.click))}${stat(fmt(t.bounces), 'Bounces', pct(o.rates.bounce))}
         ${stat(fmt(t.unsubscribes), 'Unsubscribes')}${stat(fmt(t.active_campaigns), 'Sending now')}${stat(fmt(t.scheduled_campaigns), 'Scheduled')}${stat(`${fmt(t.smtp_servers)} <span class="muted h3">/ ${fmt(t.smtp_total)}</span>`, 'Servers working')}
       </div>
       <section class="card"><h2 class="h3">Activity</h2>${lineChart(o.series, [{ key: 'sent', name: 'Sent', color: COLORS.sent }, { key: 'opens', name: 'Opens', color: COLORS.opens }, { key: 'clicks', name: 'Clicks', color: COLORS.clicks }, { key: 'bounces', name: 'Bounces', color: COLORS.bounces }], 'Emails sent, opened, clicked and bounced per day')}
         <p class="hint" style="margin-top:8px">Open counts are estimates. Privacy features, blocked images and mail scanners change them.</p></section>
       <div class="two">
         <section class="card"><h2 class="h3">Recent campaigns</h2>${o.recent.length ? `<dl class="kv">${o.recent.map((c) => `<dt><a href="#/email/campaign/${c.id}">${esc(c.name)}</a></dt><dd>${badge(c.status)}</dd>`).join('')}</dl>` : '<p class="muted">No campaigns yet.</p>'}</section>
         <section class="card"><h2 class="h3">Server performance</h2>${o.smtp.length ? `<dl class="kv">${o.smtp.map((s) => `<dt>${esc(s.name)}</dt><dd class="num">${fmt(s.sent)} sent, ${fmt(s.bounced)} bounced</dd>`).join('')}</dl>` : '<p class="muted">No servers yet.</p>'}</section>
       </div>
       ${o.campaigns.length ? `<section><h2 class="h3" style="margin-bottom:16px">Campaign comparison</h2><div class="wrap" role="region" aria-label="Campaign comparison" tabindex="0"><table><thead><tr><th scope="col">Campaign</th><th scope="col" class="num">Sent</th><th scope="col" class="num">Open rate</th><th scope="col" class="num">Click rate</th><th scope="col" class="num">Bounce rate</th></tr></thead><tbody>${o.campaigns.map((c) => `<tr><td><a href="#/email/campaign/${c.id}">${esc(c.name)}</a></td><td class="num">${fmt(c.stats.submitted)}</td><td class="num">${pct(c.stats.rates.open)}</td><td class="num">${pct(c.stats.rates.click)}</td><td class="num">${pct(c.stats.rates.bounce)}</td></tr>`).join('')}</tbody></table></div></section>` : ''}`);
  }

  /* ---------- campaigns list ---------- */
  async function campaigns(status = '') {
    const { campaigns: rows } = await api('/email/campaigns' + (status ? '?status=' + status : ''));
    page('campaigns', 'Campaigns', 'Every email you have drafted, scheduled or sent.', `<a class="btn" href="#/email/new">${ICON.send} Create campaign</a>`, `
      <div class="row"><label class="sr" for="em-filter">Filter by status</label><select id="em-filter" style="width:auto"><option value="">All statuses</option>${['draft', 'scheduled', 'sending', 'paused', 'completed', 'failed', 'cancelled'].map((s) => `<option value="${s}"${s === status ? ' selected' : ''}>${STAT[s][2]}</option>`).join('')}</select></div>
      ${rows.length ? `<div class="wrap" role="region" aria-label="Campaigns" tabindex="0"><table><thead><tr><th scope="col">Campaign</th><th scope="col">Status</th><th scope="col">Audience</th><th scope="col">Sender</th><th scope="col">Date</th><th scope="col" class="num">Recipients</th><th scope="col" class="num">Delivered</th><th scope="col" class="num">Open</th><th scope="col" class="num">Click</th><th scope="col" class="num">Bounce</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>${
        rows.map((c) => `<tr><td><a href="#/email/campaign/${c.id}">${esc(c.name)}</a><div class="hint">${esc(c.category || '')} ${esc(c.created_by || '')}</div></td><td>${badge(c.status)}</td><td>${esc({ all: 'All eligible', segment: 'Segment', tags: 'Tags', manual: 'Selected', group: 'Group' }[c.audience_label] ?? c.audience_label)}</td><td>${esc(c.from_email || (c.smtp_ids.includes(0) ? 'Outreachly sending' : c.smtp_count ? `${c.smtp_count} server(s)` : 'Not set'))}</td><td class="subtle">${esc(when(c.scheduled_at || c.started_at || c.created_at))}</td><td class="num">${fmt(c.recipients)}</td><td class="num">${fmt(c.delivered || c.accepted)}</td><td class="num">${pct(c.rates.open)}</td><td class="num">${pct(c.rates.click)}</td><td class="num">${pct(c.rates.bounce)}</td><td class="num"><button class="btn ghost sm" data-em="dup" data-id="${c.id}">Duplicate</button></td></tr>`).join('')}</tbody></table></div>`
      : `<div class="wrap"><div class="empty"><p>No campaigns yet. Create one to start emailing your contacts.</p></div></div>`}`);
  }

  /* ---------- campaign wizard and editor ---------- */
  const STEPS = [['details', 'Details'], ['audience', 'Audience'], ['sender', 'Sender'], ['content', 'Content'], ['sending', 'Sending'], ['review', 'Review and send']];
  let W = null; // wizard state
  let ED = null; // editor state: { blocks, theme, mode, html, text, undo, redo }
  const cloneBlocks = (b) => JSON.parse(JSON.stringify(b));
  const edPush = () => { ED.undo.push(JSON.stringify({ b: ED.blocks, t: ED.theme })); if (ED.undo.length > 50) ED.undo.shift(); ED.redo = []; };
  const sample = { first_name: 'Adaeze' };

  const defaultSend = { min_gap: 3, max_gap: 8, per_hour: 0, per_day: 0, pause_after: 0, pause_minutes: 10, auto_resume: true, window: null };
  const blankDraft = () => ({ name: '', description: '', category: '', tags: '', subject: '', preview_text: '', from_name: '', from_email: '', reply_to: '', audience: { type: 'all' }, strategy: 'round_robin', smtp_ids: [], cfg: { ...defaultSend }, track_opens: true, track_clicks: true, ab: {}, attachments: [], tz: 'Africa/Lagos' });

  async function wizard(id, step = 'details', fromTemplate = '') {
    const [servers, groups, segs, settings, managed, tagsR] = await Promise.all([api('/email/smtp-servers'), api('/groups'), api('/email/segments'), api('/email/settings'), api('/email/managed'), api('/email/tags')]);
    if (!W || String(W.id ?? '') !== String(id ?? '') || W.fresh) {
      W = { id: id || null, d: blankDraft(), step, servers: servers.servers, groups: groups.groups, segs: segs.segments, managed, tags: tagsR.tags, review: null, test: null, fresh: false };
      if (id) {
        const { campaign } = await api('/email/campaigns/' + id);
        W.d = { ...blankDraft(), ...campaign, cfg: { ...defaultSend, ...campaign.cfg } };
        ED = { blocks: campaign.blocks ?? null, theme: campaign.theme ?? {}, mode: campaign.blocks ? 'blocks' : 'html', html: campaign.html ?? '', text: campaign.text ?? '', undo: [], redo: [] };
      } else {
        const s = settings.settings;
        Object.assign(W.d, { from_name: s.sender_name, from_email: s.sender_email, reply_to: s.reply_to, tz: s.tz, cfg: { ...defaultSend, ...s.cfg }, track_opens: !!s.track_opens, track_clicks: !!s.track_clicks, smtp_ids: s.default_smtp_id ? [s.default_smtp_id] : [] });
        ED = { blocks: [defaultBlock('heading'), defaultBlock('paragraph'), defaultBlock('button'), { ...defaultBlock('footer') }], theme: {}, mode: 'blocks', html: '', text: '', undo: [], redo: [] };
        if (fromTemplate) {
          const { template: t } = await api('/email/templates/' + fromTemplate);
          W.d.subject = t.subject; W.d.preview_text = t.preview_text; W.d.category = t.category; W.d.name = t.name.replace(/ starter$/, '');
          ED = t.blocks ? { blocks: t.blocks, theme: t.theme ?? {}, mode: 'blocks', html: '', text: '', undo: [], redo: [] } : { blocks: null, theme: {}, mode: 'html', html: t.html, text: t.text, undo: [], redo: [] };
        }
      }
    }
    W.step = step;
    W.servers = servers.servers; W.managed = managed;
    renderStep();
  }

  const stepBar = () => `<ol class="steps" aria-label="Campaign steps">${STEPS.map(([k, l], i) => `<li ${W.step === k ? 'aria-current="step"' : ''}><button type="button" data-em="goto" data-step="${k}"><span>${i + 1}</span> ${l}</button></li>`).join('')}</ol>`;
  const nav = (i) => `<div class="row" style="margin-top:8px">${i > 0 ? B('secondary', 'Back', `data-em="goto" data-step="${STEPS[i - 1][0]}" data-save="1"`) : ''}${i < STEPS.length - 1 ? B('', 'Save and continue', `data-em="goto" data-step="${STEPS[i + 1][0]}" data-save="1"`) : ''}${B('ghost', 'Save draft', 'data-em="save-draft"')}</div>`;

  function renderStep() {
    const i = STEPS.findIndex(([k]) => k === W.step);
    const d = W.d;
    let body = '';
    if (W.step === 'details') {
      body = `<div class="card" style="max-width:720px"><h2 class="h3">Campaign details</h2>
        <div class="field"><label for="w-name">Campaign name</label><input id="w-name" class="input" data-w="name" value="${esc(d.name)}" maxlength="120" required><span class="hint">Only you and your team see this.</span></div>
        <div class="field"><label for="w-desc">Internal description</label><input id="w-desc" class="input" data-w="description" value="${esc(d.description)}" maxlength="500"></div>
        <div class="two"><div class="field"><label for="w-cat">Category</label><input id="w-cat" class="input" data-w="category" value="${esc(d.category)}" maxlength="60" placeholder="Newsletter"></div>
        <div class="field"><label for="w-tags">Tags</label><input id="w-tags" class="input" data-w="tags" value="${esc(d.tags)}" maxlength="200" placeholder="november, promo"></div></div></div>${nav(i)}`;
    } else if (W.step === 'audience') {
      const a = d.audience ?? { type: 'all' };
      body = `<div class="card" style="max-width:720px"><h2 class="h3">Who should get this?</h2>
        <div class="field"><label for="w-atype">Send to</label><select id="w-atype" data-em-change="atype"><option value="all"${a.type === 'all' ? ' selected' : ''}>All eligible contacts</option><option value="segment"${a.type === 'segment' ? ' selected' : ''}>A saved segment</option><option value="tags"${a.type === 'tags' ? ' selected' : ''}>Contacts with tags</option><option value="group"${a.type === 'group' ? ' selected' : ''}>A group</option></select></div>
        ${a.type === 'segment' ? `<div class="field"><label for="w-seg">Segment</label><select id="w-seg" data-em-change="aseg"><option value="">Choose a segment</option>${W.segs.map((s) => `<option value="${s.id}"${String(a.segment_id) === String(s.id) ? ' selected' : ''}>${esc(s.name)} (${fmt(s.count)})</option>`).join('')}</select></div>` : ''}
        ${a.type === 'tags' ? `<div class="field"><label for="w-atags">Tags (comma separated)</label><input id="w-atags" class="input" data-em-change="atags" value="${esc((a.tags ?? []).join(', '))}" placeholder="vip, lagos"><span class="hint">${W.tags.length ? 'Your tags: ' + esc(W.tags.join(', ')) : 'Add tags to contacts by importing a tags column.'}</span></div>` : ''}
        ${a.type === 'group' ? `<div class="field"><label for="w-grp">Group</label><select id="w-grp" data-em-change="agrp"><option value="">Choose a group</option>${W.groups.map((g) => `<option value="${g.id}"${String(a.group_id) === String(g.id) ? ' selected' : ''}>${esc(g.name)} (${fmt(g.members)})</option>`).join('')}</select></div>` : ''}
        <div id="aud-box" class="alert info" aria-live="polite">${ICON.users}<p>Checking who this reaches...</p></div>
        <p class="hint">Unsubscribed, suppressed, invalid and unconsented addresses are left out automatically. Uploading a list does not give you permission to email it: tick the consent box when you import.</p></div>${nav(i)}`;
    } else if (W.step === 'sender') {
      const own = W.servers.filter((s) => s.status === 'active' || s.tested_ok);
      body = `<div class="card" style="max-width:720px"><h2 class="h3">Sender</h2>
        <div class="two"><div class="field"><label for="w-fn">Sender name</label><input id="w-fn" class="input" data-w="from_name" value="${esc(d.from_name)}" maxlength="80" placeholder="Your business"></div>
        <div class="field"><label for="w-fe">Sender email</label><input id="w-fe" class="input" type="email" data-w="from_email" value="${esc(d.from_email)}" placeholder="hello@yourbusiness.com"><span class="hint">Must belong to a connected server's domain. Not used with Outreachly sending.</span></div></div>
        <div class="field"><label for="w-rt">Reply-to address</label><input id="w-rt" class="input" type="email" data-w="reply_to" value="${esc(d.reply_to)}" placeholder="Where replies should go"></div>
        <fieldset class="field"><legend class="label">Send using</legend>
          ${W.managed.enabled ? `<label class="check"><input type="checkbox" data-em-change="smtp" value="0" ${d.smtp_ids.includes(0) ? 'checked' : ''}><span>Outreachly sending <span class="hint">${naira(W.managed.price_per_1000_ngn)} per 1,000 emails${W.managed.discount_pct ? `, ${W.managed.discount_pct}% enterprise discount applied` : ''}. No server setup.</span></span></label>` : ''}
          ${own.map((s) => `<label class="check"><input type="checkbox" data-em-change="smtp" value="${s.id}" ${d.smtp_ids.includes(s.id) ? 'checked' : ''}><span>${esc(s.name)} <span class="hint">${esc(s.sender_email)}, ${fmt(s.usage.remaining_today)} left today</span></span></label>`).join('')}
          ${!own.length && !W.managed.enabled ? `<p class="muted">No server is ready. <a href="#/email/smtp">Set up sending</a> first.</p>` : ''}</fieldset>
        ${d.smtp_ids.filter(Boolean).length > 1 ? `<div class="field"><label for="w-strat">When using more than one server</label><select id="w-strat" data-w="strategy"><option value="round_robin"${d.strategy === 'round_robin' ? ' selected' : ''}>Round robin (take turns)</option><option value="weighted"${d.strategy === 'weighted' ? ' selected' : ''}>Weighted (by server weight)</option><option value="priority"${d.strategy === 'priority' ? ' selected' : ''}>Priority (use the first until its limit)</option></select><span class="hint">Servers are never switched to get around a provider's limits.</span></div>` : ''}</div>${nav(i)}`;
    } else if (W.step === 'content') {
      body = editorHtml(i);
    } else if (W.step === 'sending') {
      const c = d.cfg, w = c.window;
      body = `<div class="card" style="max-width:720px"><h2 class="h3">Sending</h2>
        <div class="field"><label for="w-when">When</label><select id="w-when" data-em-change="when"><option value="now">Send as soon as I confirm</option><option value="later"${W.later ? ' selected' : ''}>Schedule for later</option></select></div>
        ${W.later ? `<div class="two"><div class="field"><label for="w-at">Date and time</label><input id="w-at" class="input" type="datetime-local" data-em-change="at" value="${esc(W.at ?? '')}"></div><div class="field"><label for="w-tz">Time zone</label><input id="w-tz" class="input" data-w="tz" value="${esc(d.tz)}"><span class="hint">For example Africa/Lagos.</span></div></div>` : ''}
        <h3 class="h3" style="margin-top:8px">Pace</h3>
        <div class="two"><div class="field"><label for="w-g1">Minimum gap between emails (seconds)</label><input id="w-g1" class="input" type="number" min="0" data-wc="min_gap" value="${c.min_gap}"></div><div class="field"><label for="w-g2">Maximum gap (seconds)</label><input id="w-g2" class="input" type="number" min="0" data-wc="max_gap" value="${c.max_gap}"></div></div>
        <div class="two"><div class="field"><label for="w-pa">Pause after this many emails (0 for never)</label><input id="w-pa" class="input" type="number" min="0" data-wc="pause_after" value="${c.pause_after}"></div><div class="field"><label for="w-pm">Pause for (minutes)</label><input id="w-pm" class="input" type="number" min="1" data-wc="pause_minutes" value="${c.pause_minutes}"></div></div>
        <label class="check"><input type="checkbox" data-wc="auto_resume" ${c.auto_resume ? 'checked' : ''}><span>Resume by itself after each pause</span></label>
        <div class="two"><div class="field"><label for="w-ph">Most emails per hour (0 for no limit)</label><input id="w-ph" class="input" type="number" min="0" data-wc="per_hour" value="${c.per_hour}"></div><div class="field"><label for="w-pd">Most emails per day (0 for no limit)</label><input id="w-pd" class="input" type="number" min="0" data-wc="per_day" value="${c.per_day}"></div></div>
        <label class="check"><input type="checkbox" data-em-change="win" ${w ? 'checked' : ''}><span>Only send inside a time window</span></label>
        ${w ? `<div class="two"><div class="field"><label for="w-ws">From hour (0 to 23)</label><input id="w-ws" class="input" type="number" min="0" max="23" data-ww="start" value="${w.start}"></div><div class="field"><label for="w-we">Until hour (1 to 24)</label><input id="w-we" class="input" type="number" min="1" max="24" data-ww="end" value="${w.end}"></div></div>
        <fieldset class="row"><legend class="label">Days</legend>${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((n, k) => `<label class="check" style="font-weight:600"><input type="checkbox" data-wd="${k}" ${w.days.includes(k) ? 'checked' : ''}><span>${n}</span></label>`).join('')}</fieldset>` : ''}
        <h3 class="h3" style="margin-top:8px">Tracking</h3>
        <label class="check"><input type="checkbox" data-wt="track_opens" ${d.track_opens ? 'checked' : ''}><span>Track opens <span class="hint">An estimate. Privacy features and scanners change it.</span></span></label>
        <label class="check"><input type="checkbox" data-wt="track_clicks" ${d.track_clicks ? 'checked' : ''}><span>Track link clicks</span></label>
        <h3 class="h3" style="margin-top:8px">A/B subject test</h3>
        <label class="check"><input type="checkbox" data-em-change="ab" ${d.ab?.enabled ? 'checked' : ''}><span>Test two subject lines first, then send the winner to everyone else</span></label>
        ${d.ab?.enabled ? `<div class="two"><div class="field"><label for="ab-a">Subject A</label><input id="ab-a" class="input" data-wab="subject_a" value="${esc(d.ab.subject_a ?? d.subject)}"></div><div class="field"><label for="ab-b">Subject B</label><input id="ab-b" class="input" data-wab="subject_b" value="${esc(d.ab.subject_b ?? '')}"></div></div>
        <div class="two"><div class="field"><label for="ab-p">Share of the audience to test (%)</label><input id="ab-p" class="input" type="number" min="2" max="50" data-wab="test_pct" value="${d.ab.test_pct ?? 20}"></div><div class="field"><label for="ab-m">Winner is the one with more</label><select id="ab-m" data-wab="metric"><option value="opens"${d.ab.metric !== 'clicks' ? ' selected' : ''}>Opens</option><option value="clicks"${d.ab.metric === 'clicks' ? ' selected' : ''}>Clicks</option></select></div></div>
        <div class="two"><div class="field"><label for="ab-d">Wait this long before choosing (minutes)</label><input id="ab-d" class="input" type="number" min="1" data-wab="duration_minutes" value="${d.ab.duration_minutes ?? 60}"></div><div class="field"><label for="ab-s">Minimum delivered per version</label><input id="ab-s" class="input" type="number" min="5" data-wab="min_sample" value="${d.ab.min_sample ?? 30}"></div></div>
        <label class="check"><input type="checkbox" data-wabc="auto" ${d.ab.auto !== false ? 'checked' : ''}><span>If there is no reliable winner, send version A to the rest. Untick to decide yourself.</span></label>` : ''}</div>${nav(i)}`;
    } else {
      body = `<div class="card" style="max-width:820px"><h2 class="h3">Review</h2><div id="rev" aria-live="polite"><p class="muted">Checking your campaign...</p></div></div>
        <div class="card" style="max-width:820px"><h2 class="h3">Send a test</h2><div class="row"><div class="field" style="flex:1;min-width:220px"><label for="w-test">Send a test to</label><input id="w-test" class="input" type="email" placeholder="you@example.com" value="${esc(getMe()?.email ?? '')}"></div>${B('secondary', 'Send test', 'data-em="test-send"')}</div><div id="test-out"></div></div>${nav(i)}`;
    }
    page('campaigns', d.name ? esc(d.name) : 'New campaign', 'Step by step. Your progress is saved as a draft.', '', `${stepBar()}${body}`);
    if (W.step === 'audience') refreshAudience();
    if (W.step === 'review') runReview();
    if (W.step === 'content') refreshPreview();
  }

  const audPayload = () => W.d.audience;
  async function refreshAudience() {
    try {
      const r = await api('/email/audience/preview', { method: 'POST', body: { audience: audPayload() } });
      const x = r.excluded, left = Object.entries({ suppressed: 'suppressed', unsubscribed: 'unsubscribed', no_consent: 'without consent', invalid: 'with invalid addresses', manual: 'excluded by you' }).filter(([k]) => x[k]).map(([k, l]) => `${fmt(x[k])} ${l}`).join(', ');
      $('#aud-box').innerHTML = `${ICON.users}<div><p><strong>${plural(r.recipients, 'person', 'people')}</strong> will get this email.</p>${left ? `<p class="hint">Left out: ${esc(left)}.</p>` : ''}${r.sample.length ? `<p class="hint">For example: ${esc(r.sample.map((s) => s.name || s.email).join(', '))}</p>` : ''}</div>`;
    } catch (e) { $('#aud-box').innerHTML = ICON.alert + `<p>${esc(e.message)}</p>`; }
  }

  /* editor */
  function editorHtml(i) {
    const d = W.d;
    const vars = ['first_name', 'last_name', 'full_name', 'email', 'company', 'phone', 'birthday', 'anniversary'];
    return `<div class="ed">
      <div class="card"><div class="two"><div class="field"><label for="w-sub">Subject line</label><input id="w-sub" class="input" data-w="subject" value="${esc(d.subject)}" maxlength="200" required></div>
        <div class="field"><label for="w-pre">Preview text</label><input id="w-pre" class="input" data-w="preview_text" value="${esc(d.preview_text)}" maxlength="200" placeholder="Shown next to the subject in the inbox"></div></div>
        <div class="row"><label class="hint" for="w-tpl">Start from a template</label><select id="w-tpl" data-em-change="tpl" style="width:auto"><option value="">Choose...</option></select>
          ${B('ghost sm', 'Undo', `data-em="undo" ${ED.undo.length ? '' : 'disabled'}`)}${B('ghost sm', 'Redo', `data-em="redo" ${ED.redo.length ? '' : 'disabled'}`)}
          <div role="group" aria-label="Editor mode" class="seg"><button type="button" data-em="mode" data-mode="blocks" aria-pressed="${ED.mode === 'blocks'}">Blocks</button><button type="button" data-em="mode" data-mode="html" aria-pressed="${ED.mode === 'html'}">HTML</button></div></div></div>
      <div class="ed-grid">
        <div class="card" id="ed-left">
          ${ED.mode === 'blocks' ? `${ED.blocks.map((b, k) => blockHtml(b, k)).join('')}
            <div class="field"><label for="ed-add">Add a block</label><div class="row"><select id="ed-add">${BLOCK_TYPES.map(([t, l]) => `<option value="${t}">${l}</option>`).join('')}</select>${B('secondary', 'Add', 'data-em="add-block"')}</div></div>
            <div class="field"><span class="label">Brand colour</span><div class="row"><input id="ed-brand" class="input" type="color" value="${esc(ED.theme.brand ?? '#6d28d9')}" style="padding:4px;width:80px" aria-label="Brand colour">${B('secondary sm', 'Apply to the whole email', 'data-em="apply-brand"')}</div><span class="hint">Recolours banners, buttons, numbers and highlight boxes in one go. You can still change any block on its own.</span></div>
            <div class="two"><div class="field"><label for="ed-font">Font</label><select id="ed-font" data-th="font">${Object.keys(FONTS).map((f) => `<option value="${f}"${(ED.theme.font ?? 'sans') === f ? ' selected' : ''}>${f}</option>`).join('')}</select></div><div class="field"><label for="ed-bg">Background colour</label><input id="ed-bg" class="input" type="color" data-th="bg" value="${esc(ED.theme.bg ?? '#f4f4f8')}" style="padding:4px"></div></div>`
          : `<div class="field"><label for="ed-html">HTML</label><textarea id="ed-html" data-ed="html" rows="18" spellcheck="false" style="font-family:monospace">${esc(ED.html)}</textarea><span class="hint">Scripts, forms and unsafe links are removed when you save.</span></div>
             <div class="field"><label for="ed-text">Plain-text version</label><textarea id="ed-text" data-ed="text" rows="5" placeholder="Leave empty to make it from the HTML">${esc(ED.text)}</textarea></div>`}
          <div class="field"><span class="label">Insert a field</span><div class="row">${vars.map((v) => `<button type="button" class="btn ghost sm" data-em="ins-var" data-v="${v}">{{${v}}}</button>`).join('')}</div>
            <span class="hint">With a fallback: {{first_name | default: "friend"}}. Variations: {Hello|Hi|Good day}. Custom fields use their column name.</span></div>
          <div class="field"><span class="label">Attachments</span><input type="file" data-em-change="attach" aria-label="Add an attachment"><div id="att-list">${(d.attachments ?? []).length ? `<p class="hint">${plural(d.attachments.length, 'file', 'files')} attached. PDF, DOCX, XLSX, CSV, JPG and PNG are allowed. For large files, add a download link instead.</p>${B('ghost sm', 'Remove all', 'data-em="att-clear"')}` : ''}</div></div>
          <div class="row">${B('secondary sm', 'Save as template', 'data-em="save-tpl"')}</div>
        </div>
        <div class="card" id="ed-right"><div class="row" style="justify-content:space-between"><h2 class="h3">Preview</h2><div role="group" aria-label="Preview type" class="seg"><button type="button" data-em="pv" data-pv="desktop" aria-pressed="${(W.pv ?? 'desktop') === 'desktop'}">Desktop</button><button type="button" data-em="pv" data-pv="mobile" aria-pressed="${W.pv === 'mobile'}">Mobile</button><button type="button" data-em="pv" data-pv="text" aria-pressed="${W.pv === 'text'}">Plain text</button></div></div>
          <div id="pv-meta" class="hint"></div><div id="pv-warn"></div><div class="pvframe ${W.pv === 'mobile' ? 'mobile' : ''}"><iframe id="pv" title="Email preview" sandbox="" ${W.pv === 'text' ? 'hidden' : ''}></iframe><pre id="pv-text" ${W.pv === 'text' ? '' : 'hidden'}></pre></div></div>
      </div></div>${nav(i)}`;
  }
  const field = (k, i, label, v, extra = '') => `<div class="field"><label for="b${i}-${k}">${label}</label><input id="b${i}-${k}" class="input" data-b="${i}:${k}" value="${esc(v ?? '')}" ${extra}></div>`;
  const COL = (k, label, b, i) => `<div class="field"><label for="b${i}-${k}">${label}</label><input id="b${i}-${k}" class="input" type="color" data-b="${i}:${k}" value="${esc(b[k] || '#ffffff')}" style="padding:4px"></div>`;
function blockHtml(b, i) {
    const name = BLOCK_TYPES.find(([t]) => t === b.type)?.[1] ?? b.type;
    let f = '';
    if (b.type === 'heading') f = field('text', i, 'Headline', b.text) + `<div class="two"><div class="field"><label for="b${i}-al">Align</label><select id="b${i}-al" data-b="${i}:align">${['left', 'center', 'right'].map((a) => `<option${b.align === a ? ' selected' : ''}>${a}</option>`).join('')}</select></div>${field('size', i, 'Size (px)', b.size, 'type="number" min="14" max="48"')}</div>`;
    else if (b.type === 'paragraph') f = `<div class="field"><label for="b${i}-t">Text</label><textarea id="b${i}-t" data-b="${i}:text" rows="5">${esc(b.text)}</textarea><span class="hint">**bold**, *italic*, [link text](https://address). A blank line starts a new paragraph.</span></div>`;
    else if (b.type === 'image') f = `<div class="field"><label for="b${i}-f">Upload an image</label><input id="b${i}-f" type="file" accept="image/png,image/jpeg,image/gif,image/webp" data-em-change="img" data-i="${i}"><span class="hint">PNG, JPG, GIF or WebP, up to 2 MB.</span></div>${field('src', i, 'Image address', b.src)}${field('alt', i, 'Description for people who cannot see the image', b.alt)}${field('link', i, 'Link when clicked (optional)', b.link)}`;
    else if (b.type === 'button') f = field('label', i, 'Button text', b.label) + field('url', i, 'Button link', b.url) + `<div class="two"><div class="field"><label for="b${i}-c">Colour</label><input id="b${i}-c" class="input" type="color" data-b="${i}:color" value="${esc(b.color)}" style="padding:4px"></div><div class="field"><label for="b${i}-al">Align</label><select id="b${i}-al" data-b="${i}:align">${['left', 'center', 'right'].map((a) => `<option${b.align === a ? ' selected' : ''}>${a}</option>`).join('')}</select></div></div>`;
    else if (b.type === 'columns') f = `<div class="two"><div class="field"><label for="b${i}-l">Left column</label><textarea id="b${i}-l" data-b="${i}:left" rows="4">${esc(b.left)}</textarea></div><div class="field"><label for="b${i}-r">Right column</label><textarea id="b${i}-r" data-b="${i}:right" rows="4">${esc(b.right)}</textarea></div></div>`;
    else if (b.type === 'spacer') f = field('height', i, 'Height (px)', b.height, 'type="number" min="4" max="120"');
    else if (b.type === 'divider') f = `<p class="hint">A thin line.</p>`;
    else if (b.type === 'social') f = `<div class="field"><label for="b${i}-s">Links, one per line as Name | address</label><textarea id="b${i}-s" data-b="${i}:links" rows="4">${esc((b.links ?? []).map((l) => `${l.name} | ${l.url}`).join('\n'))}</textarea></div>`;
    else if (b.type === 'footer') f = `<div class="field"><label for="b${i}-t">Business name and address</label><textarea id="b${i}-t" data-b="${i}:text" rows="3">${esc(b.text)}</textarea><span class="hint">An unsubscribe link is added for you.</span></div>`;
    else if (b.type === 'html') f = `<div class="field"><label for="b${i}-h">HTML</label><textarea id="b${i}-h" data-b="${i}:html" rows="5" spellcheck="false" style="font-family:monospace">${esc(b.html)}</textarea></div>`;
    else if (b.type === 'brandbar') f = field('text', i, 'Business name', b.text) + `<div class="field"><label for="b${i}-lg">Upload your logo</label><input id="b${i}-lg" type="file" accept="image/png,image/jpeg,image/gif,image/webp" data-em-change="img" data-i="${i}" data-key="logo"><span class="hint">Shown beside the name. ${b.logo ? 'A logo is set.' : ''}</span></div><label class="check"><input type="checkbox" data-bchk="${i}:hideName" ${b.hideName ? 'checked' : ''}><span>Show only the logo</span></label>` + `<div class="two">${COL('bg', 'Bar colour', b, i)}${COL('color', 'Text colour', b, i)}</div>`;
    else if (b.type === 'hero') f = field('eyebrow', i, 'Small label above', b.eyebrow) + field('title', i, 'Big message', b.title) + field('text', i, 'Supporting line', b.text) + field('label', i, 'Button text (leave empty for no button)', b.label) + field('url', i, 'Button link', b.url) + `<div class="two">${COL('bg', 'Banner colour', b, i)}${COL('color', 'Text colour', b, i)}${COL('btnBg', 'Button colour', b, i)}${COL('btnColor', 'Button text colour', b, i)}</div>`;
    else if (b.type === 'highlight') f = field('big', i, 'Big text, such as a code', b.big) + field('caption', i, 'Small text under it', b.caption) + `<div class="two">${COL('bg', 'Box colour', b, i)}${COL('color', 'Text colour', b, i)}</div>`;
    else if (b.type === 'details') f = `<div class="field"><label for="b${i}-r">Rows, one per line as Label | value</label><textarea id="b${i}-r" data-b="${i}:rows" rows="5">${esc((b.rows ?? []).map((r) => `${r.k} | ${r.v}`).join('\n'))}</textarea></div>`;
    else if (b.type === 'steps') f = `<div class="field"><label for="b${i}-s">Steps, one per line as Title | description</label><textarea id="b${i}-s" data-b="${i}:items" rows="6">${esc((b.items ?? []).map((r) => `${r.title} | ${r.text}`).join('\n'))}</textarea></div>${COL('color', 'Number colour', b, i)}`;
    if (['heading', 'paragraph', 'columns', 'footer'].includes(b.type)) f += `<div class="field"><label for="b${i}-bg">Section background (optional)</label><div class="row"><input id="b${i}-bg" class="input" type="color" data-b="${i}:bg" value="${esc(b.bg || '#ffffff')}" style="padding:4px;width:80px"><button type="button" class="btn ghost sm" data-em="bg-clear" data-i="${i}">Clear</button></div></div>`;
    return `<fieldset class="blk"><legend>${i + 1}. ${esc(name)}</legend>${f}<div class="row"><button type="button" class="btn ghost sm" data-em="blk-up" data-i="${i}" ${i ? '' : 'disabled'} aria-label="Move block ${i + 1} up">Up</button><button type="button" class="btn ghost sm" data-em="blk-down" data-i="${i}" ${i < ED.blocks.length - 1 ? '' : 'disabled'} aria-label="Move block ${i + 1} down">Down</button><button type="button" class="btn ghost sm" data-em="blk-dup" data-i="${i}">Duplicate</button><button type="button" class="btn ghost sm" data-em="blk-del" data-i="${i}">Remove</button></div></fieldset>`;
  }
  let pvTimer = null;
  function refreshPreview() {
    clearTimeout(pvTimer);
    pvTimer = setTimeout(async () => {
      if (!$('#pv')) return;
      try {
        const body = { subject: W.d.subject, preview_text: W.d.preview_text, text: ED.text, ...(ED.mode === 'blocks' ? { blocks: ED.blocks, theme: ED.theme } : { html: ED.html }) };
        const r = await api('/email/preview', { method: 'POST', body });
        $('#pv').srcdoc = r.html ?? `<pre style="font:14px sans-serif;white-space:pre-wrap">${esc(r.text)}</pre>`;
        $('#pv-text').textContent = r.text;
        $('#pv-meta').innerHTML = `Subject: <strong>${esc(r.subject)}</strong> <span class="subtle">(shown with sample contact ${esc(r.contact.name)})</span>`;
        const v = r.validation;
        $('#pv-warn').innerHTML = [...v.errors.map((e) => alertBox('err', e)), ...v.warnings.slice(0, 4).map((e) => alertBox('warn', e))].join('');
      } catch (e) { $('#pv-warn').innerHTML = alertBox('err', e.message); }
    }, 350);
  }
  const bodyPayload = () => ({ ...(ED.mode === 'blocks' ? { blocks: ED.blocks, theme: ED.theme } : { html: ED.html, blocks: null }), text: ED.text });
  async function saveDraft() {
    const d = W.d;
    if (!d.name.trim()) throw new Error('Give the campaign a name first.');
    const body = { name: d.name, description: d.description, category: d.category, tags: d.tags, subject: d.subject, preview_text: d.preview_text, from_name: d.from_name, from_email: d.from_email, reply_to: d.reply_to, audience: d.audience, strategy: d.strategy, smtp_ids: d.smtp_ids, cfg: d.cfg, track_opens: d.track_opens, track_clicks: d.track_clicks, ab: d.ab?.enabled ? d.ab : {}, attachments: d.attachments, tz: d.tz, ...bodyPayload() };
    if (W.id) await api('/email/campaigns/' + W.id, { method: 'PUT', body });
    else { const r = await api('/email/campaigns', { method: 'POST', body }); W.id = r.id; history.replaceState(null, '', `#/email/new/${W.id}`); }
  }
  async function runReview() {
    const box = $('#rev');
    try {
      await saveDraft();
      const v = await api(`/email/campaigns/${W.id}/validate`, { method: 'POST' });
      W.review = v;
      const ok = !v.errors.length;
      box.innerHTML = `${v.errors.map((e) => alertBox('err', e)).join('')}${v.warnings.map((e) => alertBox('warn', e)).join('')}
        <dl class="kv"><dt>Recipients</dt><dd class="num">${fmt(v.recipients)}</dd><dt>Left out (suppressed, unsubscribed, no consent)</dt><dd class="num">${fmt(v.excluded.suppressed + v.excluded.unsubscribed + v.excluded.no_consent + v.excluded.invalid)}</dd>
        <dt>Room on your servers today</dt><dd class="num">${fmt(v.capacity_today)}</dd><dt>Estimated sending time</dt><dd class="num">${esc(dur(v.estimated_seconds))}</dd><dt>Sender</dt><dd>${esc(v.from || 'Outreachly sending')}</dd>
        <dt>SPF, DKIM, DMARC</dt><dd>${['spf', 'dkim', 'dmarc'].map((k) => `${k.toUpperCase()} ${esc(v.authentication[k])}`).join(', ')}</dd></dl>
        <div class="row" style="margin-top:12px">${ok ? (W.later ? B('', `${ICON.clock} Schedule campaign`, 'data-em="schedule"') : B('', `${ICON.send} Confirm and send`, 'data-em="send-ask"')) : ''}${B('ghost', 'Save draft', 'data-em="save-draft"')}</div>
        <div id="send-confirm" hidden class="alert warn" style="margin-top:12px">${ICON.alert}<div style="display:grid;gap:12px"><p>This starts sending to ${plural(v.recipients, 'person', 'people')}. You can pause or cancel at any time.</p><div class="row">${B('', 'Yes, send now', 'data-em="send"')}${B('secondary', 'Not yet', 'data-em="send-cancel"')}</div></div></div>`;
    } catch (e) { box.innerHTML = alertBox('err', e.message); }
  }

  async function loadTemplates(select) {
    const { templates } = await api('/email/templates');
    select.innerHTML = '<option value="">Choose...</option>' + templates.map((t) => `<option value="${t.id}">${esc(t.category)}: ${esc(t.name)}</option>`).join('');
  }

  /* ---------- campaign detail and report ---------- */
  async function campaign(id) {
    const r = await api(`/email/campaigns/${id}/report`);
    const c = r.campaign, s = r.stats;
    if (c.status === 'draft') { location.hash = `#/email/new/${id}`; return; }
    const act = c.status === 'sending' ? B('secondary', `${ICON.pause} Pause`, `data-em="c-pause" data-id="${id}"`) : c.status === 'paused' ? B('', `${ICON.send} Resume`, `data-em="c-resume" data-id="${id}"`) : '';
    const cancel = ['sending', 'paused', 'scheduled'].includes(c.status) ? B('ghost', 'Cancel campaign', `data-em="c-cancel" data-id="${id}"`) : '';
    const abx = r.ab.config.enabled ? abPanel(r.ab, id) : '';
    const rec = (await api(`/email/campaigns/${id}/recipients`)).recipients;
    page('campaigns', esc(c.name), `${badge(c.status)} <span class="muted">${esc(c.subject)}</span>`, `${act}${cancel}${B('secondary', 'Duplicate', `data-em="dup" data-id="${id}"`)}${B('secondary', 'Export CSV', `data-em="export" data-id="${id}"`)}`, `
      ${c.pause_reason ? alertBox('warn', c.pause_reason) : ''}
      <div class="grid">
        <div class="card stat"><div class="n">${fmt(s.submitted)} <span class="muted h3">/ ${fmt(s.total)}</span></div><div class="l">Sent to server</div>${s.total ? `<div class="progress"><i style="width:${Math.round((s.submitted / s.total) * 100)}%"></i></div>` : ''}</div>
        <div class="card stat"><div class="n">${fmt(s.queued + s.held)}</div><div class="l">Waiting to send</div></div>
        <div class="card stat"><div class="n">${fmt(s.delivered)}</div><div class="l">Delivered</div><div class="hint">${s.delivered ? 'Confirmed by provider events' : 'Needs provider webhooks'}</div></div>
        <div class="card stat"><div class="n">${pct(s.rates.open)}</div><div class="l">Open rate</div><div class="hint">${fmt(s.unique_opens)} unique, an estimate</div></div>
        <div class="card stat"><div class="n">${pct(s.rates.click)}</div><div class="l">Click rate</div><div class="hint">${fmt(s.unique_clicks)} unique</div></div>
        <div class="card stat"><div class="n">${pct(s.rates.bounce)}</div><div class="l">Bounce rate</div><div class="hint">${fmt(s.bounced)} bounced</div></div>
        <div class="card stat"><div class="n">${pct(s.rates.click_to_open)}</div><div class="l">Click to open</div></div>
        <div class="card stat"><div class="n">${fmt(r.unsubscribes)}</div><div class="l">Unsubscribes</div></div></div>
      <p class="hint">Rates use ${s.delivery_basis === 'delivered' ? 'delivered emails' : 'emails the server accepted, minus bounces,'} as the base. Accepted means your provider took the message. It does not guarantee inbox delivery.</p>
      ${abx}
      <div class="two">
        <section class="card"><h2 class="h3">Link performance</h2>${r.links.length ? `<dl class="kv">${r.links.map((l) => `<dt style="overflow-wrap:anywhere">${esc(l.url)}</dt><dd class="num">${fmt(l.clicks)} clicks, ${fmt(l.unique_clicks)} people</dd>`).join('')}</dl>` : '<p class="muted">No tracked clicks yet.</p>'}</section>
        <section class="card"><h2 class="h3">Server performance</h2>${r.smtp.length ? `<dl class="kv">${r.smtp.map((x) => `<dt>${esc(x.name)}</dt><dd class="num">${fmt(x.sent)} sent, ${fmt(x.bounced)} bounced</dd>`).join('')}</dl>` : '<p class="muted">Nothing sent yet.</p>'}</section>
        <section class="card"><h2 class="h3">Bounces</h2>${r.bounces.length ? `<dl class="kv">${r.bounces.map((b) => `<dt>${esc(b.reason)} <span class="hint">${esc(b.type)}</span></dt><dd class="num">${fmt(b.n)}</dd>`).join('')}</dl>` : '<p class="muted">No bounces.</p>'}</section>
        <section class="card"><h2 class="h3">Most engaged</h2>${r.engaged.length ? `<dl class="kv">${r.engaged.slice(0, 8).map((x) => `<dt>${esc(x.email)}</dt><dd class="num">${fmt(x.opens)} opens, ${fmt(x.clicks)} clicks</dd>`).join('')}</dl>` : '<p class="muted">No engagement yet.</p>'}</section>
      </div>
      <section class="card"><h2 class="h3">Activity</h2>${r.activity.length ? `<dl class="kv">${r.activity.map((a) => `<dt>${esc(a.email ?? '')} <span class="hint">${esc(a.type)}</span></dt><dd class="subtle">${esc(when(a.at))}</dd>`).join('')}</dl>` : '<p class="muted">Events appear here as people open and click.</p>'}</section>
      <section><div class="row" style="justify-content:space-between;margin-bottom:12px"><h2 class="h3">Recipients</h2><select id="em-rfilter" data-id="${id}" aria-label="Filter recipients" style="width:auto"><option value="">All</option>${['queued', 'held', 'sent', 'delivered', 'bounced', 'failed', 'skipped'].map((x) => `<option value="${x}">${STAT[x][2]}</option>`).join('')}</select></div><div id="rec-table">${recTable(rec)}</div></section>`);
  }
  const recTable = (rec) => (rec.length ? `<div class="wrap" role="region" aria-label="Recipients" tabindex="0"><table><thead><tr><th scope="col">Email</th><th scope="col">Status</th><th scope="col">Version</th><th scope="col">Detail</th></tr></thead><tbody>${rec.map((r) => `<tr><td>${esc(r.email)}</td><td>${badge(r.status)}</td><td>${esc(r.variant ?? '')}</td><td class="subtle">${esc(r.bounce_reason || r.error || (r.submitted_at ? when(r.submitted_at) : ''))}</td></tr>`).join('')}</tbody></table></div>` : '<div class="wrap"><div class="empty"><p>Nothing here.</p></div></div>');
  function abPanel(ab, id) {
    const st = ab.state, cnt = st.counts;
    return `<section class="card"><h2 class="h3">A/B subject test</h2>
      <div class="two"><div><p class="label">Version A</p><p>${esc(ab.config.subject_a)}</p>${cnt ? `<p class="hint">${fmt(cnt.A.n)} delivered, ${fmt(cnt.A.opens)} opens, ${fmt(cnt.A.clicks)} clicks</p>` : ''}</div><div><p class="label">Version B</p><p>${esc(ab.config.subject_b)}</p>${cnt ? `<p class="hint">${fmt(cnt.B.n)} delivered, ${fmt(cnt.B.opens)} opens, ${fmt(cnt.B.clicks)} clicks</p>` : ''}</div></div>
      <p>${st.phase === 'testing' ? 'Testing now. The winner is chosen automatically after the wait you set.' : st.phase === 'awaiting' ? esc(st.note) : st.winner ? `Version ${esc(st.winner)} was sent to the rest. ${esc(st.note ?? '')}` : ''}</p>
      ${st.phase === 'awaiting' ? `<div class="row">${B('', 'Send version A to the rest', `data-em="ab-win" data-id="${id}" data-w="A"`)}${B('secondary', 'Send version B to the rest', `data-em="ab-win" data-id="${id}" data-w="B"`)}</div>` : ''}</section>`;
  }

  /* ---------- templates ---------- */
  async function templates(cat = '') {
    const { templates: ts, categories } = await api('/email/templates?thumbs=1' + (cat ? '&category=' + encodeURIComponent(cat) : ''));
    page('templates', 'Templates', 'Reusable emails. Starter templates are shared by Outreachly, copy one to make it yours.', `<a class="btn" href="#/email/new?blank=1">${ICON.send} New campaign</a>`, `
      <div class="row"><label class="sr" for="em-cat">Category</label><select id="em-cat" style="width:auto"><option value="">All categories</option>${categories.map((c) => `<option${c === cat ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
      ${ts.length ? `<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px;border:0;box-shadow:none;background:none">${ts.map((t) => `<article class="card" style="gap:8px"><div class="tplthumb" aria-hidden="true"><iframe tabindex="-1" sandbox="" title="" srcdoc="${esc(t.html ?? '')}"></iframe></div><div class="row" style="justify-content:space-between"><span class="badge b-info">${esc(t.category)}</span>${t.is_shared ? '<span class="hint">Starter</span>' : ''}</div><h2 class="h3">${esc(t.name)}</h2><p class="muted">${esc(t.subject || t.description)}</p><div class="row"><a class="btn sm" href="#/email/new?template=${t.id}">Use</a><button class="btn secondary sm" data-em="tpl-preview" data-id="${t.id}">Preview</button><button class="btn ghost sm" data-em="tpl-dup" data-id="${t.id}">Duplicate</button>${t.is_shared ? '' : `<button class="btn ghost sm" data-em="tpl-del" data-id="${t.id}">Delete</button>`}<button class="btn ghost sm" data-em="tpl-export" data-id="${t.id}">Export</button></div></article>`).join('')}</div><div id="tpl-pv"></div>`
      : '<div class="wrap"><div class="empty"><p>No templates yet. Save one from the campaign editor.</p></div></div>'}`);
  }

  /* ---------- sending: servers, managed sending, webhook ---------- */
  let srvEdit = null;
  async function smtp(editId = '') {
    const [{ servers }, { providers }, managed, hook] = await Promise.all([api('/email/smtp-servers'), api('/email/providers'), api('/email/managed'), api('/email/webhook')]);
    const e = editId ? servers.find((s) => String(s.id) === String(editId)) : null;
    srvEdit = e ?? null;
    const v = (k, d = '') => esc(e?.[k] ?? d);
    page('smtp', 'Sending', 'Choose how your emails are sent. Use Outreachly sending, or connect your own SMTP servers.', '', `
      <section class="card"><h2 class="h3">Outreachly sending</h2>${managed.enabled ? `<p>We send for you. No setup, no SMTP. ${naira(managed.price_per_1000_ngn)} per 1,000 emails${managed.discount_pct ? `, <strong>${managed.discount_pct}% less</strong> on your enterprise plan (list price ${naira(managed.list_price_per_1000_ngn)})` : ''}. Up to ${fmt(managed.daily_limit)} a day.</p><p class="hint">This month: ${fmt(managed.used_this_month)} emails, about ${naira(managed.cost_this_month_ngn)}. Pick "Outreachly sending" in the Sender step of a campaign.</p>` : '<p class="muted">Outreachly sending is not switched on yet. Connect your own SMTP server below.</p>'}</section>
      ${servers.length ? `<div class="wrap" role="region" aria-label="SMTP servers" tabindex="0"><table><thead><tr><th scope="col">Server</th><th scope="col">Provider</th><th scope="col">Sender</th><th scope="col">Status</th><th scope="col" class="num">Daily limit</th><th scope="col" class="num">Sent today</th><th scope="col" class="num">Remaining</th><th scope="col">Last used</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>${servers.map((s) => `<tr><td>${esc(s.name)}<div class="hint">${esc(s.host)}:${s.port}</div></td><td>${esc(s.provider)}</td><td>${esc(s.sender_email)}</td><td>${badge(s.status)}${s.last_error ? `<div class="hint">${esc(s.last_error)}</div>` : ''}</td><td class="num">${fmt(s.daily_limit)}</td><td class="num">${fmt(s.usage.today)}</td><td class="num">${fmt(s.usage.remaining_today)}</td><td class="subtle">${esc(when(s.last_used_at))}</td><td class="num"><button class="btn ghost sm" data-em="srv-test" data-id="${s.id}">Test</button><a class="btn ghost sm" href="#/email/smtp?edit=${s.id}">Edit</a>${s.status === 'active' ? `<button class="btn ghost sm" data-em="srv-pause" data-id="${s.id}">Pause</button>` : `<button class="btn ghost sm" data-em="srv-activate" data-id="${s.id}">Activate</button>`}<button class="btn ghost sm" data-em="srv-del" data-id="${s.id}">Delete</button></td></tr>`).join('')}</tbody></table></div><div id="srv-out"></div>`
      : `<div class="wrap"><div class="empty"><p>No SMTP server connected yet. Connect your email provider to send from your own domain.</p></div></div>`}
      <form class="card" data-em-form="srv" style="max-width:820px"><h2 class="h3">${e ? 'Edit ' + esc(e.name) : 'Connect an SMTP server'}</h2>
        <div class="two"><div class="field"><label for="s-name">Server name</label><input id="s-name" class="input" name="name" required value="${v('name')}" maxlength="80"></div>
          <div class="field"><label for="s-prov">Provider</label><select id="s-prov" name="provider" data-em-change="prov">${providers.map((p) => `<option value="${p.id}" data-host="${esc(p.host ?? '')}" data-port="${p.port ?? ''}" data-enc="${p.encryption ?? ''}"${(e?.provider ?? 'custom') === p.id ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div></div>
        <div class="two"><div class="field"><label for="s-host">SMTP host</label><input id="s-host" class="input" name="host" required value="${v('host')}" placeholder="smtp.yourprovider.com"></div><div class="field"><label for="s-port">Port</label><input id="s-port" class="input" name="port" type="number" required value="${v('port', 587)}"></div></div>
        <div class="two"><div class="field"><label for="s-enc">Encryption</label><select id="s-enc" name="encryption">${[['starttls', 'STARTTLS (port 587)'], ['tls', 'SSL/TLS (port 465)'], ['none', 'None (not recommended)']].map(([k, l]) => `<option value="${k}"${(e?.encryption ?? 'starttls') === k ? ' selected' : ''}>${l}</option>`).join('')}</select></div><div class="field"><label for="s-auth">Authentication</label><select id="s-auth" name="auth">${[['plain', 'Plain'], ['login', 'Login'], ['none', 'None']].map(([k, l]) => `<option value="${k}"${(e?.auth ?? 'plain') === k ? ' selected' : ''}>${l}</option>`).join('')}</select></div></div>
        <div class="two"><div class="field"><label for="s-user">Username</label><input id="s-user" class="input" name="username" value="${v('username')}" autocomplete="off"></div><div class="field"><label for="s-pass">Password or API key</label><input id="s-pass" class="input" name="password" type="password" autocomplete="new-password" placeholder="${e?.has_secret ? 'Leave empty to keep the saved one' : ''}"></div></div>
        <div class="two"><div class="field"><label for="s-sn">Sender name</label><input id="s-sn" class="input" name="sender_name" value="${v('sender_name')}"></div><div class="field"><label for="s-se">Sender email</label><input id="s-se" class="input" name="sender_email" type="email" required value="${v('sender_email')}"></div></div>
        <div class="two"><div class="field"><label for="s-dl">Daily sending limit</label><input id="s-dl" class="input" name="daily_limit" type="number" min="1" required value="${v('daily_limit', 500)}"></div><div class="field"><label for="s-hl">Hourly limit (optional)</label><input id="s-hl" class="input" name="hourly_limit" type="number" min="1" value="${v('hourly_limit', '')}"></div></div>
        <div class="two"><div class="field"><label for="s-g1">Minimum gap (seconds)</label><input id="s-g1" class="input" name="min_gap" type="number" min="0" value="${v('min_gap', 0)}"></div><div class="field"><label for="s-g2">Maximum gap (seconds)</label><input id="s-g2" class="input" name="max_gap" type="number" min="0" value="${v('max_gap', 0)}"></div></div>
        <div class="two"><div class="field"><label for="s-w">Weight (for weighted rotation)</label><input id="s-w" class="input" name="weight" type="number" min="1" value="${v('weight', 1)}"></div><div class="field"><label for="s-p">Priority (1 is used first)</label><input id="s-p" class="input" name="priority" type="number" min="1" value="${v('priority', 1)}"></div></div>
        <div class="field"><label for="s-to">Send a test message to (optional)</label><input id="s-to" class="input" name="test_to" type="email" placeholder="you@example.com"></div>
        <div id="srv-test-out" aria-live="polite"></div><div id="srv-err"></div>
        <div class="row"><button class="btn secondary" type="button" data-em="srv-try">Test connection</button><button class="btn" type="submit">${e ? 'Save changes' : 'Save server'}</button>${e ? '<a class="btn ghost" href="#/email/smtp">Cancel</a>' : ''}</div>
        <p class="hint">A server must pass the connection test before it can send. A passing test does not guarantee inbox delivery. Your password is encrypted and is never shown again.</p></form>
      <section class="card" style="max-width:820px"><h2 class="h3">Delivery and bounce reports</h2><p class="muted">To count delivered, bounced and spam-complaint emails, point your provider's webhook at this address. SendGrid, Mailgun, Postmark, Brevo, Amazon SES (through SNS) and plain JSON are understood.</p><div class="field"><label for="hook">Your webhook address</label><input id="hook" class="input" readonly value="${esc(hook.url)}" onfocus="this.select()"></div></section>`);
  }
  const srvBody = (f) => { const o = Object.fromEntries(new FormData(f)); for (const k of ['port', 'daily_limit', 'min_gap', 'max_gap', 'weight', 'priority']) if (o[k] !== '') o[k] = Number(o[k]); if (o.hourly_limit === '') o.hourly_limit = null; else o.hourly_limit = Number(o.hourly_limit); if (!o.password) delete o.password; return o; };
  const stepsHtml = (r) => `<div class="alert ${r.ok ? 'ok' : 'err'}" role="status">${r.ok ? ICON.check : ICON.alert}<div><p><strong>${r.ok ? 'Connected' : esc({ auth_error: 'Authentication failed', timeout: 'Connection timed out', invalid_host: 'Invalid host', tls_error: 'TLS error', sender_rejected: 'Sender rejected', sending_restricted: 'Sending restricted', provider_unavailable: 'Provider unavailable', connection_failed: 'Could not connect' }[r.status] ?? r.status)}</strong></p>${r.error ? `<p>${esc(r.error)}</p>` : ''}<ul>${(r.steps ?? []).map((s) => `<li>${s.ok ? 'Passed' : 'Failed'}: ${esc(s.step)}${s.detail ? ` <span class="hint">${esc(s.detail)}</span>` : ''}</li>`).join('')}</ul>${r.ok ? '<p class="hint">A successful connection does not guarantee inbox delivery.</p>' : ''}</div></div>`;

  /* ---------- segments ---------- */
  async function segments() {
    const [{ segments: segs }, { tags }, { groups }] = await Promise.all([api('/email/segments'), api('/email/tags'), api('/groups')]);
    page('segments', 'Segments', 'Save a filter once, then send to it again and again.', '', `
      <form class="card" data-em-form="seg" style="max-width:720px"><h2 class="h3">New segment</h2>
        <div class="field"><label for="g-name">Name</label><input id="g-name" class="input" name="name" required maxlength="80" placeholder="VIP customers in Lagos"></div>
        <div class="field"><label for="g-tags">Has all of these tags (comma separated)</label><input id="g-tags" class="input" name="tags" placeholder="vip, lagos"><span class="hint">${tags.length ? 'Your tags: ' + esc(tags.join(', ')) : 'Add a tags column when you import contacts.'}</span></div>
        <div class="two"><div class="field"><label for="g-co">Company contains</label><input id="g-co" class="input" name="company"></div>${groups.length ? `<div class="field"><label for="g-gr">In group</label><select id="g-gr" name="group_id"><option value="">Any</option>${groups.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>` : ''}</div>
        <div class="field"><label for="g-st">Email check result</label><select id="g-st" name="email_status"><option value="">Any</option>${['valid', 'risky', 'role', 'unknown'].map((s) => `<option>${s}</option>`).join('')}</select></div>
        <div id="seg-err"></div><button class="btn" type="submit">Save segment</button></form>
      ${segs.length ? `<div class="wrap" role="region" aria-label="Segments" tabindex="0"><table><thead><tr><th scope="col">Segment</th><th scope="col">Filter</th><th scope="col" class="num">People</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>${segs.map((s) => `<tr><td>${esc(s.name)}</td><td class="subtle">${esc(Object.entries(s.filter).filter(([, v]) => v && (!Array.isArray(v) || v.length)).map(([k, v]) => `${k}: ${[].concat(v).join(', ')}`).join('; ') || 'Everyone')}</td><td class="num">${fmt(s.count)}</td><td class="num"><button class="btn ghost sm" data-em="seg-del" data-id="${s.id}">Delete</button></td></tr>`).join('')}</tbody></table></div>`
      : '<div class="wrap"><div class="empty"><p>No saved segments yet.</p></div></div>'}`);
  }

  /* ---------- verification ---------- */
  async function verify(jobId = '') {
    const { jobs } = await api('/email/verification/jobs');
    let detail = null;
    if (jobId) detail = await api('/email/verification/jobs/' + jobId);
    const counts = (c) => ['valid', 'invalid', 'risky', 'disposable', 'role', 'unknown'].map((k) => `<div class="card stat"><div class="n">${fmt(c[k] ?? 0)}</div><div class="l">${STAT[k][2]}</div></div>`).join('');
    page('verify', 'Email verification', 'Find invalid, disposable and risky addresses before you send. It checks format, domain and mail server records. It does not probe mailboxes, which is unreliable and can hurt your sender reputation.', '', `
      <form class="card" data-em-form="verify" style="max-width:720px"><h2 class="h3">Check addresses</h2>
        <div class="field"><label for="v-src">What to check</label><select id="v-src" name="source"><option value="contacts">All my contacts</option><option value="csv">A CSV file</option><option value="list">Pasted addresses</option></select></div>
        <div class="field"><label for="v-file">CSV file</label><input id="v-file" type="file" accept=".csv,text/csv,text/plain" data-em-change="vfile"><span class="hint" id="v-fs">The email column is found automatically.</span></div>
        <div class="field"><label for="v-list">Or paste addresses</label><textarea id="v-list" name="list" rows="4"></textarea></div>
        <label class="check"><input type="checkbox" name="apply" checked><span>Save the result on my contacts, so invalid addresses are skipped when sending</span></label>
        <div id="v-err"></div><button class="btn" type="submit">Start check</button></form>
      ${detail ? `<section><h2 class="h3" style="margin-bottom:12px">Result: ${plural(detail.job.total, 'address', 'addresses')} <span class="hint">${esc(when(detail.job.created_at))}</span></h2><div class="grid">${counts(detail.job.counts)}</div>
        <div class="row" style="margin:12px 0">${B('secondary', 'Download report', `data-em="v-report" data-id="${jobId}"`)}${B('secondary', 'Update my contacts', `data-em="v-apply" data-id="${jobId}"`)}</div>
        <div class="wrap" role="region" aria-label="Results" tabindex="0"><table><thead><tr><th scope="col">Address</th><th scope="col">Result</th><th scope="col">Why</th></tr></thead><tbody>${detail.results.map((r) => `<tr><td>${esc(r.email)}</td><td>${badge(r.status)}</td><td class="subtle">${esc(r.reason)}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
      ${jobs.length ? `<section><h2 class="h3" style="margin-bottom:12px">Past checks</h2><div class="wrap"><table><thead><tr><th scope="col">Date</th><th scope="col">Source</th><th scope="col" class="num">Addresses</th><th scope="col" class="num">Valid</th><th scope="col" class="num">Invalid</th><th scope="col"><span class="sr">Open</span></th></tr></thead><tbody>${jobs.map((j) => `<tr><td>${esc(when(j.created_at))}</td><td>${esc(j.source)}</td><td class="num">${fmt(j.total)}</td><td class="num">${fmt(j.counts.valid)}</td><td class="num">${fmt(j.counts.invalid)}</td><td class="num"><a class="btn ghost sm" href="#/email/verify?job=${j.id}">Open</a></td></tr>`).join('')}</tbody></table></div></section>` : ''}`);
  }

  /* ---------- deliverability ---------- */
  async function deliverability() {
    const [h, { domains }] = await Promise.all([api('/email/deliverability/health'), api('/email/deliverability/domains')]);
    const chk = (c) => (!c ? '' : `<div class="alert ${c.status === 'pass' ? 'ok' : c.status === 'missing' || c.status === 'error' ? 'err' : 'warn'}">${c.status === 'pass' ? ICON.check : ICON.alert}<div><p><strong>${esc(c.check.toUpperCase())}: ${esc(STAT[c.status]?.[2] ?? c.status)}</strong></p>${c.record ? `<p class="hint" style="overflow-wrap:anywhere">${esc(c.record)}</p>` : ''}${c.explanation ? `<p>${esc(c.explanation)}</p>` : ''}${(c.issues ?? []).map((i) => `<p>${esc(i)}</p>`).join('')}${c.guidance ? `<p class="hint">${esc(c.guidance)}</p>` : ''}</div></div>`);
    page('deliverability', 'Deliverability', 'Check that your domain is set up so mailbox providers trust your email.', '', `
      ${h.warnings.map((w) => alertBox(w.level === 'danger' ? 'err' : w.level === 'info' ? 'ok' : 'warn', w.text)).join('')}
      <div class="grid"><div class="card stat"><div class="n">${fmt(h.sent)}</div><div class="l">Sent in 30 days</div></div><div class="card stat"><div class="n">${h.hard_bounce_rate}%</div><div class="l">Hard bounce rate</div><div class="hint">${fmt(h.hard_bounces)} hard, ${fmt(h.soft_bounces)} soft</div></div><div class="card stat"><div class="n">${h.complaint_rate}%</div><div class="l">Complaint rate</div><div class="hint">${fmt(h.complaints)} complaints</div></div><div class="card stat"><div class="n">${fmt(h.suppression_activity.reduce((n, x) => n + x.n, 0))}</div><div class="l">Added to suppression</div></div></div>
      <form class="card" data-em-form="dns" style="max-width:720px"><h2 class="h3">Check a sending domain</h2>
        <div class="two"><div class="field"><label for="d-dom">Domain</label><input id="d-dom" class="input" name="domain" required placeholder="yourbusiness.com" value="${esc(domains[0]?.domain ?? '')}"></div><div class="field"><label for="d-sel">DKIM selector</label><input id="d-sel" class="input" name="selector" placeholder="default" value="${esc(domains[0]?.selector ?? '')}"><span class="hint">From your email provider.</span></div></div>
        <div class="row">${B('', 'Check SPF', 'type="submit" data-which="spf"')}${B('', 'Check DKIM', 'type="submit" data-which="dkim"')}${B('', 'Check DMARC', 'type="submit" data-which="dmarc"')}${B('secondary', 'Check all', 'type="submit" data-which="all"')}</div><div id="dns-out" aria-live="polite" style="display:grid;gap:12px"></div>
        <p class="hint">Passing SPF, DKIM and DMARC helps, but it does not guarantee inbox placement.</p></form>
      ${domains.length ? `<section><h2 class="h3" style="margin-bottom:12px">Checked domains</h2><div class="wrap"><table><thead><tr><th scope="col">Domain</th><th scope="col">SPF</th><th scope="col">DKIM</th><th scope="col">DMARC</th><th scope="col">Checked</th></tr></thead><tbody>${domains.map((d) => `<tr><td>${esc(d.domain)}</td><td>${badge(d.spf?.status ?? 'unchecked')}</td><td>${badge(d.dkim?.status ?? 'unchecked')}</td><td>${badge(d.dmarc?.status ?? 'unchecked')}</td><td class="subtle">${esc(when(d.checked_at))}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
      ${h.servers.length ? `<section class="card"><h2 class="h3">Provider status</h2><dl class="kv">${h.servers.map((s) => `<dt>${esc(s.name)}</dt><dd>${badge(s.status)}</dd>`).join('')}</dl></section>` : ''}`);
    h.chk = chk; deliverability.chk = chk;
  }

  /* ---------- suppression list ---------- */
  async function suppressions() {
    const { suppressions: rows } = await api('/email/suppressions');
    page('suppressions', 'Suppression list', 'People who will never receive your marketing email.', B('secondary', 'Export CSV', 'data-em="sup-export"'), `
      <form class="card" data-em-form="sup" style="max-width:720px"><h2 class="h3">Block addresses</h2><div class="field"><label for="u-em">Email addresses</label><textarea id="u-em" name="emails" rows="3" required placeholder="one@example.com, two@example.com"></textarea></div>
        <div class="field"><label for="u-re">Reason</label><select id="u-re" name="reason"><option value="manual">Blocked by me</option><option value="legal">Legal or compliance</option><option value="invalid">Invalid address</option></select></div><div id="sup-err"></div><button class="btn" type="submit">Add to list</button></form>
      ${rows.length ? `<div class="wrap" role="region" aria-label="Suppressed addresses" tabindex="0"><table><thead><tr><th scope="col">Address</th><th scope="col">Reason</th><th scope="col">Source</th><th scope="col">Added</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(r.email)}</td><td>${esc({ unsubscribed: 'Unsubscribed', hard_bounce: 'Hard bounce', spam_complaint: 'Spam complaint', manual: 'Blocked by you', invalid: 'Invalid address', legal: 'Legal or compliance' }[r.reason] ?? r.reason)}</td><td class="subtle">${esc(r.source)}</td><td class="subtle">${esc(when(r.created_at))}</td><td class="num">${['unsubscribed', 'spam_complaint'].includes(r.reason) ? '' : `<button class="btn ghost sm" data-em="sup-del" data-id="${r.id}">Remove</button>`}</td></tr>`).join('')}</tbody></table></div>` : '<div class="wrap"><div class="empty"><p>Nobody is suppressed yet. Unsubscribes, hard bounces and complaints appear here automatically.</p></div></div>'}`);
  }

  /* ---------- settings ---------- */
  async function settings() {
    const [{ settings: s }, { servers }, { entries }] = await Promise.all([api('/email/settings'), api('/email/smtp-servers'), api('/email/audit')]);
    page('settings', 'Email settings', 'Defaults for new campaigns.', '', `
      <form class="card" data-em-form="settings" style="max-width:720px"><h2 class="h3">Defaults</h2>
        <div class="two"><div class="field"><label for="t-sn">Sender name</label><input id="t-sn" class="input" name="sender_name" value="${esc(s.sender_name)}"></div><div class="field"><label for="t-se">Sender email</label><input id="t-se" class="input" name="sender_email" type="email" value="${esc(s.sender_email)}"></div></div>
        <div class="field"><label for="t-rt">Reply-to address</label><input id="t-rt" class="input" name="reply_to" type="email" value="${esc(s.reply_to)}"></div>
        <div class="two"><div class="field"><label for="t-sv">Default sending server</label><select id="t-sv" name="default_smtp_id"><option value="">None</option>${servers.map((x) => `<option value="${x.id}"${s.default_smtp_id === x.id ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div><div class="field"><label for="t-tz">Time zone</label><input id="t-tz" class="input" name="tz" value="${esc(s.tz)}"></div></div>
        <div class="two"><div class="field"><label for="t-g1">Default minimum gap (seconds)</label><input id="t-g1" class="input" name="min_gap" type="number" min="0" value="${s.cfg.min_gap}"></div><div class="field"><label for="t-g2">Default maximum gap (seconds)</label><input id="t-g2" class="input" name="max_gap" type="number" min="0" value="${s.cfg.max_gap}"></div></div>
        <label class="check"><input type="checkbox" name="track_opens" ${s.track_opens ? 'checked' : ''}><span>Track opens by default</span></label><label class="check"><input type="checkbox" name="track_clicks" ${s.track_clicks ? 'checked' : ''}><span>Track clicks by default</span></label>
        <div id="set-err"></div><button class="btn" type="submit">Save settings</button></form>
      <section><h2 class="h3" style="margin-bottom:12px">Recent changes</h2>${entries.length ? `<div class="wrap" role="region" aria-label="Activity log" tabindex="0"><table><thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">What</th></tr></thead><tbody>${entries.slice(0, 30).map((e) => `<tr><td class="subtle">${esc(when(e.at))}</td><td>${esc(e.actor)}</td><td>${esc(e.action)} ${esc(e.resource_id ?? '')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Nothing yet.</p>'}</section>`);
  }

  /* ---------- admin section ---------- */
  async function adminHtml() {
    try {
      const [e, m, q] = await Promise.all([api('/admin/email'), api('/admin/email/managed'), api('/admin/email/quotas')]);
      const L = e.limits;
      return `<section class="card"><h2 class="h3">Email platform</h2><p class="muted">Limits apply to every customer. They are enforced on the server.</p>
        <div class="grid"><div class="card stat"><div class="n">${fmt(e.stats.sent_30d)}</div><div class="l">Emails sent in 30 days</div><div class="hint">${fmt(e.stats.bounced_30d)} bounced</div></div><div class="card stat"><div class="n">${fmt(e.stats.servers)}</div><div class="l">Customer SMTP servers</div></div><div class="card stat"><div class="n">${fmt(e.stats.sending)}</div><div class="l">Sending now</div></div><div class="card stat"><div class="n">${fmt(e.stats.campaigns)}</div><div class="l">Email campaigns</div></div></div>
        <form data-em-form="limits" style="display:grid;gap:12px;margin-top:16px"><h3 class="h3">Limits</h3><div class="two"><div class="field"><label for="l1">SMTP servers per customer</label><input id="l1" class="input" name="max_smtp" type="number" value="${L.max_smtp}"></div><div class="field"><label for="l2">Campaigns per customer</label><input id="l2" class="input" name="max_campaigns" type="number" value="${L.max_campaigns}"></div><div class="field"><label for="l3">Largest attachment (MB)</label><input id="l3" class="input" name="max_attachment_mb" type="number" value="${L.max_attachment_mb}"></div><div class="field"><label for="l4">All attachments on a campaign (MB)</label><input id="l4" class="input" name="max_total_attachment_mb" type="number" value="${L.max_total_attachment_mb}"></div><div class="field"><label for="l5">Largest image (MB)</label><input id="l5" class="input" name="max_image_mb" type="number" value="${L.max_image_mb}"></div><div class="field"><label for="l6">Addresses per verification job</label><input id="l6" class="input" name="max_verify_per_job" type="number" value="${L.max_verify_per_job}"></div></div><div id="lim-err"></div><div><button class="btn" type="submit">Save limits</button></div></form></section>
        <section class="card"><h2 class="h3">Plan caps</h2><p class="muted">What each plan includes per month. Heavier users move up a plan.</p><div class="wrap"><table><thead><tr><th scope="col">Plan</th><th scope="col">Contacts</th><th scope="col">WhatsApp messages a month</th><th scope="col">Emails a month</th><th scope="col">File storage (MB)</th><th scope="col">Address checks a month</th><th scope="col"><span class="sr">Save</span></th></tr></thead><tbody>${q.plans.map((p) => `<tr><td>${esc(p.name)}</td><td><input class="input" aria-label="${esc(p.name)} contacts" type="number" data-q="contacts" data-plan="${p.id}" value="${p.quota.contacts}"></td><td><input class="input" aria-label="${esc(p.name)} WhatsApp messages a month" type="number" data-q="whatsapp_monthly" data-plan="${p.id}" value="${p.quota.whatsapp_monthly}"></td><td><input class="input" aria-label="${esc(p.name)} emails a month" type="number" data-q="email_monthly" data-plan="${p.id}" value="${p.quota.email_monthly}"></td><td><input class="input" aria-label="${esc(p.name)} storage" type="number" data-q="storage_mb" data-plan="${p.id}" value="${p.quota.storage_mb}"></td><td><input class="input" aria-label="${esc(p.name)} address checks" type="number" data-q="verify_monthly" data-plan="${p.id}" value="${p.quota.verify_monthly}"></td><td class="num"><button class="btn secondary sm" data-em="q-save" data-plan="${p.id}">Save</button></td></tr>`).join('')}</tbody></table></div></section>
        <section class="card"><h2 class="h3">Managed sending</h2><p class="muted">Customers who do not want to run SMTP can send through your servers. Enterprise plans get a lower rate. A customer who brings their own verified SMTP server instead costs you nothing to send for, so they get money off their plan instead.</p>
        <form data-em-form="managed" style="display:grid;gap:12px"><label class="check"><input type="checkbox" name="enabled" ${m.settings.enabled ? 'checked' : ''}><span>Offer Outreachly sending to customers</span></label>
          <div class="two"><div class="field"><label for="m1">Price per 1,000 emails (naira)</label><input id="m1" class="input" name="price_per_1000_ngn" type="number" min="0" value="${m.settings.price_per_1000_ngn}"></div><div class="field"><label for="m2">Enterprise discount (%)</label><input id="m2" class="input" name="enterprise_discount_pct" type="number" min="0" max="90" value="${m.settings.enterprise_discount_pct}"></div><div class="field"><label for="m3">Daily limit per customer</label><input id="m3" class="input" name="daily_per_customer" type="number" min="1" value="${m.settings.daily_per_customer}"></div><div class="field"><label for="m4">Discount for bringing your own SMTP (%)</label><input id="m4" class="input" name="own_smtp_discount_pct" type="number" min="0" max="90" value="${m.settings.own_smtp_discount_pct}"></div></div>
          <div id="man-err"></div><div><button class="btn" type="submit">Save managed sending</button></div></form>
        ${m.servers.length ? `<div class="wrap" style="margin-top:12px"><table><thead><tr><th scope="col">Shared server</th><th scope="col">Status</th><th scope="col" class="num">Today</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>${m.servers.map((s) => `<tr><td>${esc(s.name)}<div class="hint">${esc(s.host)} from ${esc(s.sender_email)}</div></td><td>${badge(s.status)}</td><td class="num">${fmt(s.usage.today)} / ${fmt(s.daily_limit)}</td><td class="num"><button class="btn ghost sm" data-em="ms-test" data-id="${s.id}">Test</button>${s.status === 'active' ? `<button class="btn ghost sm" data-em="ms-pause" data-id="${s.id}">Pause</button>` : `<button class="btn ghost sm" data-em="ms-activate" data-id="${s.id}">Activate</button>`}<button class="btn ghost sm" data-em="ms-del" data-id="${s.id}">Delete</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted" style="margin-top:12px">No shared server yet. Add one below. Use a provider such as Amazon SES with your own verified domain.</p>'}
        <form data-em-form="msrv" style="display:grid;gap:12px;margin-top:16px"><h3 class="h3">Add a shared server</h3><div class="two"><div class="field"><label for="ms1">Name</label><input id="ms1" class="input" name="name" required></div><div class="field"><label for="ms2">Host</label><input id="ms2" class="input" name="host" required placeholder="email-smtp.eu-west-1.amazonaws.com"></div><div class="field"><label for="ms3">Port</label><input id="ms3" class="input" name="port" type="number" value="587"></div><div class="field"><label for="ms4">Username</label><input id="ms4" class="input" name="username" autocomplete="off"></div><div class="field"><label for="ms5">Password</label><input id="ms5" class="input" name="password" type="password" autocomplete="new-password"></div><div class="field"><label for="ms6">Sender email (your verified domain)</label><input id="ms6" class="input" name="sender_email" type="email" required></div><div class="field"><label for="ms7">Sender name</label><input id="ms7" class="input" name="sender_name" value="Outreachly"></div><div class="field"><label for="ms8">Daily limit</label><input id="ms8" class="input" name="daily_limit" type="number" value="50000"></div></div><div id="ms-err"></div><div><button class="btn secondary" type="submit">Add server</button></div></form>
        ${m.usage.length ? `<h3 class="h3" style="margin-top:16px">Managed sending this month</h3><dl class="kv">${m.usage.map((u) => `<dt>${esc(u.email)}</dt><dd class="num">${fmt(u.sent)} emails</dd>`).join('')}</dl>` : ''}</section>`;
    } catch { return ''; }
  }

  /* ---------- routing ---------- */
  async function route(parts, qs) {
    const [, sub, a] = parts;
    const q = new URLSearchParams(qs ?? '');
    if (!sub) return overview(q.get('range') ?? '30');
    if (sub === 'campaigns') return campaigns(q.get('status') ?? '');
    if (sub === 'new') { if (a || q.get('blank') || q.get('template') || !W) W = null; return wizard(a ?? null, 'details', q.get('template') ?? ''); }
    if (sub === 'campaign') return campaign(a);
    if (sub === 'templates') return templates(q.get('category') ?? '');
    if (sub === 'smtp') return smtp(q.get('edit') ?? '');
    if (sub === 'segments') return segments();
    if (sub === 'verify') return verify(q.get('job') ?? '');
    if (sub === 'deliverability') return deliverability();
    if (sub === 'suppressions') return suppressions();
    if (sub === 'settings') return settings();
    return overview();
  }

  /* ---------- events ---------- */
  const setPath = (o, p, v) => { o[p] = v; };
  document.addEventListener('input', (ev) => {
    const t = ev.target;
    if (!W && !ED) return;
    if (t.dataset.w) { W.d[t.dataset.w] = t.value; if (['subject', 'preview_text'].includes(t.dataset.w)) refreshPreview(); }
    else if (t.dataset.b) {
      const [i, k] = t.dataset.b.split(':'); const b = ED.blocks[Number(i)]; if (!b) return;
      if (k === 'rows') b.rows = t.value.split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((x) => x[0]).map(([k2, v]) => ({ k: k2, v: v ?? '' }));
      else if (k === 'items') b.items = t.value.split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((x) => x[0]).map(([title, text]) => ({ title, text: text ?? '' }));
      else if (k === 'links') b.links = t.value.split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((x) => x[0]).map(([name, url]) => ({ name, url: url ?? '' }));
      else b[k] = ['size', 'height', 'width'].includes(k) ? Number(t.value) : t.value;
      refreshPreview();
    } else if (t.dataset.ed) { ED[t.dataset.ed] = t.value; refreshPreview(); }
    else if (t.dataset.wc) { const k = t.dataset.wc; W.d.cfg[k] = t.type === 'checkbox' ? t.checked : Number(t.value); }
    else if (t.dataset.ww) W.d.cfg.window[t.dataset.ww] = Number(t.value);
    else if (t.dataset.wab) W.d.ab[t.dataset.wab] = ['test_pct', 'duration_minutes', 'min_sample'].includes(t.dataset.wab) ? Number(t.value) : t.value;
  });
  document.addEventListener('change', async (ev) => {
    const t = ev.target;
    try {
      if (t.id === 'em-range') return (location.hash = '#/email?range=' + t.value);
      if (t.id === 'em-filter') return (location.hash = '#/email/campaigns' + (t.value ? '?status=' + t.value : ''));
      if (t.id === 'em-cat') return (location.hash = '#/email/templates' + (t.value ? '?category=' + encodeURIComponent(t.value) : ''));
      if (t.id === 'em-rfilter') { const r = await api(`/email/campaigns/${t.dataset.id}/recipients${t.value ? '?status=' + t.value : ''}`); $('#rec-table').innerHTML = recTable(r.recipients); return; }
      if (t.dataset.b) { if (!ED) return; return; }
      if (t.dataset.th) { edPush(); ED.theme[t.dataset.th] = t.value; refreshPreview(); return; }
      if (t.dataset.bchk) { const [i, k] = t.dataset.bchk.split(':'); edPush(); ED.blocks[Number(i)][k] = t.checked; refreshPreview(); return; }
      if (t.dataset.wt) { W.d[t.dataset.wt] = t.checked; return; }
      if (t.dataset.wabc) { W.d.ab[t.dataset.wabc] = t.checked; return; }
      if (t.dataset.wd != null) { const w = W.d.cfg.window; const k = Number(t.dataset.wd); w.days = t.checked ? [...new Set([...w.days, k])].sort() : w.days.filter((x) => x !== k); return; }
      const c = t.dataset.emChange; if (!c) return;
      if (c === 'prov') { const o = t.selectedOptions[0]; if (o.dataset.host) $('#s-host').value = o.dataset.host; if (o.dataset.port) $('#s-port').value = o.dataset.port; if (o.dataset.enc) $('#s-enc').value = o.dataset.enc; }
      else if (c === 'atype') { W.d.audience = { type: t.value }; renderStep(); }
      else if (c === 'aseg') { W.d.audience = { type: 'segment', segment_id: t.value ? Number(t.value) : null }; refreshAudience(); }
      else if (c === 'atags') { W.d.audience = { type: 'tags', tags: t.value.split(',').map((x) => x.trim()).filter(Boolean) }; refreshAudience(); }
      else if (c === 'agrp') { W.d.audience = { type: 'group', group_id: t.value ? Number(t.value) : null }; refreshAudience(); }
      else if (c === 'smtp') { const id = Number(t.value); W.d.smtp_ids = t.checked ? [...new Set([...W.d.smtp_ids, id])] : W.d.smtp_ids.filter((x) => x !== id); renderStep(); }
      else if (c === 'when') { W.later = t.value === 'later'; renderStep(); }
      else if (c === 'at') W.at = t.value;
      else if (c === 'win') { W.d.cfg.window = t.checked ? { start: 8, end: 18, days: [0, 1, 2, 3, 4, 5, 6] } : null; renderStep(); }
      else if (c === 'ab') { W.d.ab = t.checked ? { enabled: true, subject_a: W.d.subject, subject_b: '', test_pct: 20, metric: 'opens', duration_minutes: 60, min_sample: 30, auto: true } : {}; renderStep(); }
      else if (c === 'tpl' && t.value) { const { template: x } = await api('/email/templates/' + t.value); edPush(); W.d.subject = x.subject || W.d.subject; W.d.preview_text = x.preview_text; ED = x.blocks ? { ...ED, blocks: x.blocks, theme: x.theme ?? {}, mode: 'blocks' } : { ...ED, blocks: null, mode: 'html', html: x.html, text: x.text }; renderStep(); }
      else if (c === 'img') { const f = t.files[0]; if (!f) return; const data = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(f); }); const r = await api('/email/files', { method: 'POST', body: { kind: 'image', name: f.name, data } }); edPush(); if (t.dataset.key) { ED.blocks[Number(t.dataset.i)][t.dataset.key] = r.url; renderStep(); return; } ED.blocks[Number(t.dataset.i)].src = r.url; if (!ED.blocks[Number(t.dataset.i)].alt) ED.blocks[Number(t.dataset.i)].alt = f.name.replace(/\.\w+$/, ''); renderStep(); }
      else if (c === 'attach') { const f = t.files[0]; if (!f) return; const data = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(f); }); const r = await api('/email/files', { method: 'POST', body: { kind: 'attachment', name: f.name, data } }); W.d.attachments = [...(W.d.attachments ?? []), r.id]; renderStep(); say(`${f.name} attached`); }
      else if (c === 'vfile') { const f = t.files[0]; if (!f) return; W.vcsv = await f.text(); $('#v-fs').textContent = `${f.name} ready.`; }
    } catch (e) { say2('err', e.message); }
  });
  document.addEventListener('submit', async (ev) => {
    const f = ev.target; const name = f.dataset.emForm; if (!name) return;
    ev.preventDefault();
    const btn = ev.submitter ?? f.querySelector('button[type=submit]'); if (btn) btn.disabled = true;
    const err = (id, m) => { const b = $('#' + id); if (b) b.innerHTML = alertBox('err', m); };
    try {
      const o = Object.fromEntries(new FormData(f));
      if (name === 'srv') { const b = srvBody(f); if (srvEdit) await api('/email/smtp-servers/' + srvEdit.id, { method: 'PUT', body: b }); else await api('/email/smtp-servers', { method: 'POST', body: b }); location.hash = '#/email/smtp'; await smtp(); say2('ok', 'Server saved. Run the connection test, then activate it.'); }
      else if (name === 'seg') { await api('/email/segments', { method: 'POST', body: { name: o.name, filter: { tags: String(o.tags ?? '').split(',').map((x) => x.trim()).filter(Boolean), company: o.company, group_id: o.group_id, email_status: o.email_status } } }); await segments(); say('Segment saved'); }
      else if (name === 'sup') { const r = await api('/email/suppressions', { method: 'POST', body: o }); await suppressions(); say2('ok', `${r.added} added.`); }
      else if (name === 'settings') { await api('/email/settings', { method: 'PUT', body: { sender_name: o.sender_name, sender_email: o.sender_email, reply_to: o.reply_to, default_smtp_id: o.default_smtp_id || null, tz: o.tz, track_opens: !!o.track_opens, track_clicks: !!o.track_clicks, cfg: { min_gap: Number(o.min_gap), max_gap: Number(o.max_gap) } } }); await settings(); say2('ok', 'Settings saved.'); }
      else if (name === 'verify') {
        const body = o.source === 'csv' ? { csv: W?.vcsv ?? '' } : o.source === 'list' ? { emails: o.list } : { source: 'contacts' };
        const r = await api('/email/verification/jobs', { method: 'POST', body: { ...body, apply: !!o.apply } }); location.hash = '#/email/verify?job=' + r.id; await verify(r.id);
      } else if (name === 'dns') {
        const which = ev.submitter?.dataset.which ?? 'all'; const out = $('#dns-out'); out.innerHTML = '<p class="muted">Checking...</p>';
        const run = (k) => api(`/email/deliverability/${k}/check`, { method: 'POST', body: { domain: o.domain, selector: o.selector } }).catch((e) => ({ check: k, status: 'error', issues: [e.message] }));
        const res = await Promise.all((which === 'all' ? ['spf', 'dkim', 'dmarc'] : [which]).map(run));
        out.innerHTML = res.map((c) => `<div class="alert ${c.status === 'pass' ? 'ok' : c.status === 'missing' || c.status === 'error' ? 'err' : 'warn'}">${c.status === 'pass' ? ICON.check : ICON.alert}<div><p><strong>${esc(c.check.toUpperCase())}: ${esc(STAT[c.status]?.[2] ?? c.status)}</strong></p>${c.record ? `<p class="hint" style="overflow-wrap:anywhere">${esc(c.record)}</p>` : ''}${c.explanation ? `<p>${esc(c.explanation)}</p>` : ''}${(c.issues ?? []).map((i) => `<p>${esc(i)}</p>`).join('')}${c.guidance ? `<p class="hint">${esc(c.guidance)}</p>` : ''}</div></div>`).join('');
      } else if (name === 'limits') { await api('/admin/email/limits', { method: 'PUT', body: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Number(v)])) }); say('Limits saved'); f.querySelector('#lim-err').innerHTML = alertBox('ok', 'Saved.'); }
      else if (name === 'managed') { await api('/admin/email/managed', { method: 'PUT', body: { enabled: !!o.enabled, price_per_1000_ngn: Number(o.price_per_1000_ngn), enterprise_discount_pct: Number(o.enterprise_discount_pct), daily_per_customer: Number(o.daily_per_customer), own_smtp_discount_pct: Number(o.own_smtp_discount_pct) } }); f.querySelector('#man-err').innerHTML = alertBox('ok', 'Saved.'); }
      else if (name === 'msrv') { await api('/admin/email/managed/servers', { method: 'POST', body: { ...o, port: Number(o.port), daily_limit: Number(o.daily_limit), auth: o.username ? 'plain' : 'none' } }); h.refreshAdmin?.(); }
    } catch (e) { err({ srv: 'srv-err', seg: 'seg-err', sup: 'sup-err', settings: 'set-err', verify: 'v-err', limits: 'lim-err', managed: 'man-err', msrv: 'ms-err' }[name] ?? 'emsg', e.message); }
    if (btn) btn.disabled = false;
  });
  const hashGo = (p) => { location.hash = p; };
  document.addEventListener('click', async (ev) => {
    const t = ev.target.closest('[data-em]'); if (!t) return;
    const act = t.dataset.em, id = t.dataset.id;
    try {
      if (act === 'goto') { if (t.dataset.save || W.step === 'content' || true) { if (W.d.name.trim() || t.dataset.save) { if (!W.d.name.trim()) throw new Error('Give the campaign a name first.'); if (W.step !== 'details' || W.d.name) await saveDraft(); } } if (W.step === 'content' && ED.mode === 'html') { /* html is saved with the draft */ } W.step = t.dataset.step; renderStep(); window.scrollTo(0, 0); return; }
      if (act === 'save-draft') { await saveDraft(); say2('ok', 'Draft saved.'); return; }
      if (act === 'mode') { if (ED.mode === t.dataset.mode) return; edPush(); if (t.dataset.mode === 'html') { const r = await api('/email/preview', { method: 'POST', body: { blocks: ED.blocks, theme: ED.theme, subject: W.d.subject, preview_text: W.d.preview_text } }); ED.mode = 'html'; ED.html = ED.blocks ? renderBlocks(ED.blocks, { ...ED.theme, preview: W.d.preview_text }) : r.html; ED.blocks = null; } else { ED.mode = 'blocks'; ED.blocks = [defaultBlock('paragraph'), defaultBlock('footer')]; } renderStep(); return; }
      if (act === 'apply-brand') { const c = $('#ed-brand').value; edPush(); ED.theme.brand = c; for (const b of ED.blocks) { if (b.type === 'hero') { b.bg = c; b.btnColor = c; } else if (b.type === 'button' || b.type === 'steps') b.color = c; else if (b.type === 'highlight') { b.color = c; b.border = c; } else if (b.type === 'brandbar' && (b.bg === '#ffffff' || b.bg === undefined)) b.color = c; else if (b.type === 'heading' && b.color && b.color !== '#1c1b29') b.color = c; } renderStep(); return; }
      if (act === 'bg-clear') { edPush(); delete ED.blocks[Number(t.dataset.i)].bg; renderStep(); return; }
      if (act === 'add-block') { edPush(); ED.blocks.push(defaultBlock($('#ed-add').value)); renderStep(); return; }
      if (['blk-up', 'blk-down', 'blk-dup', 'blk-del'].includes(act)) { edPush(); const i = Number(t.dataset.i), b = ED.blocks; if (act === 'blk-up') [b[i - 1], b[i]] = [b[i], b[i - 1]]; else if (act === 'blk-down') [b[i + 1], b[i]] = [b[i], b[i + 1]]; else if (act === 'blk-dup') b.splice(i + 1, 0, cloneBlocks(b[i])); else b.splice(i, 1); renderStep(); return; }
      if (act === 'undo' || act === 'redo') { const from = act === 'undo' ? ED.undo : ED.redo, to = act === 'undo' ? ED.redo : ED.undo; if (!from.length) return; to.push(JSON.stringify({ b: ED.blocks, t: ED.theme })); const s = JSON.parse(from.pop()); ED.blocks = s.b; ED.theme = s.t; renderStep(); return; }
      if (act === 'ins-var') { const v = `{{${t.dataset.v}}}`; const el = document.activeElement; const target = ED.mode === 'blocks' ? ($('#ed-left [data-b]:focus') ?? [...document.querySelectorAll('#ed-left textarea[data-b]')].at(0)) : $('#ed-html'); if (target) { const s = target.selectionStart ?? target.value.length; target.value = target.value.slice(0, s) + v + target.value.slice(target.selectionEnd ?? s); target.dispatchEvent(new Event('input', { bubbles: true })); target.focus(); } void el; return; }
      if (act === 'pv') { W.pv = t.dataset.pv; document.querySelectorAll('[data-em=pv]').forEach((b) => b.setAttribute('aria-pressed', b === t)); $('#pv').hidden = W.pv === 'text'; $('#pv-text').hidden = W.pv !== 'text'; document.querySelector('.pvframe').classList.toggle('mobile', W.pv === 'mobile'); return; }
      if (act === 'att-clear') { W.d.attachments = []; renderStep(); return; }
      if (act === 'save-tpl') { const name = prompt?.('Template name', W.d.name || 'My template'); if (!name) return; const cat = 'Newsletter'; await api('/email/templates', { method: 'POST', body: { name, category: cat, subject: W.d.subject, preview_text: W.d.preview_text, ...bodyPayload() } }); say2('ok', 'Saved as a template.'); return; }
      if (act === 'send-ask') { $('#send-confirm').hidden = false; $('#send-confirm button')?.focus(); return; }
      if (act === 'send-cancel') { $('#send-confirm').hidden = true; return; }
      if (act === 'send') { const r = await api(`/email/campaigns/${W.id}/send`, { method: 'POST' }); const cid = W.id; W = null; location.hash = '#/email/campaign/' + cid; say(`${r.queued} emails queued`); return; }
      if (act === 'schedule') { if (!W.at) throw new Error('Choose the date and time.'); const r = await api(`/email/campaigns/${W.id}/schedule`, { method: 'POST', body: { at: new Date(W.at).getTime() } }); const cid = W.id; W = null; location.hash = '#/email/campaign/' + cid; say('Campaign scheduled'); return r; }
      if (act === 'test-send') { const r = await api(`/email/campaigns/${W.id}/test-send`, { method: 'POST', body: { to: [$('#w-test').value] } }); $('#test-out').innerHTML = r.results.map((x) => alertBox(x.ok ? 'ok' : 'err', x.ok ? `Test sent to ${x.to}.` : `${x.to}: ${x.error}`)).join(''); return; }
      if (act === 'dup') { const r = await api(`/email/campaigns/${id}/duplicate`, { method: 'POST' }); W = null; hashGo('#/email/new/' + r.id); return; }
      if (['c-pause', 'c-resume', 'c-cancel'].includes(act)) { await api(`/email/campaigns/${id}/${act.slice(2)}`, { method: 'POST' }); await campaign(id); return; }
      if (act === 'ab-win') { await api(`/email/campaigns/${id}/ab-winner`, { method: 'POST', body: { winner: t.dataset.w } }); await campaign(id); return; }
      if (act === 'export') return download(`/email/analytics/export?campaign_id=${id}`, `campaign-${id}.csv`);
      if (act === 'notif-read') { await api('/email/notifications/read', { method: 'POST' }); await overview(); return; }
      if (act === 'tpl-dup') { await api(`/email/templates/${id}/duplicate`, { method: 'POST' }); await templates(); say('Template copied'); return; }
      if (act === 'tpl-del') { await api(`/email/templates/${id}`, { method: 'DELETE' }); await templates(); return; }
      if (act === 'tpl-export') return download(`/email/templates/${id}/export`, 'template.html');
      if (act === 'tpl-preview') { const { template: x } = await api('/email/templates/' + id); $('#tpl-pv').innerHTML = `<section class="card"><h2 class="h3">${esc(x.name)}</h2><div class="pvframe"><iframe title="Template preview" sandbox="" srcdoc="${esc(x.html)}"></iframe></div></section>`; $('#tpl-pv').scrollIntoView({ behavior: 'smooth' }); return; }
      if (act === 'srv-try') { const f = t.closest('form'); const out = $('#srv-test-out'); out.innerHTML = '<p class="muted">Testing...</p>'; const b = srvBody(f); b.test_to = f.test_to.value || undefined; if (srvEdit && !b.password) { const r = await api(`/email/smtp-servers/${srvEdit.id}/test`, { method: 'POST', body: { test_to: b.test_to } }); out.innerHTML = stepsHtml(r); return; } const r = await api('/email/smtp-servers/test', { method: 'POST', body: b }); out.innerHTML = stepsHtml(r); return; }
      if (act === 'srv-test') { t.disabled = true; const r = await api(`/email/smtp-servers/${id}/test`, { method: 'POST', body: {} }); await smtp(); $('#srv-out').innerHTML = stepsHtml(r); return; }
      if (act === 'srv-pause') { await api(`/email/smtp-servers/${id}/pause`, { method: 'POST' }); await smtp(); return; }
      if (act === 'srv-activate') { await api(`/email/smtp-servers/${id}/activate`, { method: 'POST' }); await smtp(); return; }
      if (act === 'srv-del') { await api(`/email/smtp-servers/${id}`, { method: 'DELETE' }); await smtp(); return; }
      if (act === 'seg-del') { await api(`/email/segments/${id}`, { method: 'DELETE' }); await segments(); return; }
      if (act === 'sup-del') { await api(`/email/suppressions/${id}`, { method: 'DELETE' }); await suppressions(); return; }
      if (act === 'sup-export') return download('/email/suppressions/export', 'suppression-list.csv');
      if (act === 'v-report') return download(`/email/verification/jobs/${id}/report`, `verification-${id}.csv`);
      if (act === 'v-apply') { const r = await api(`/email/verification/jobs/${id}/apply`, { method: 'POST' }); say2('ok', `${r.updated} contacts updated.`); return; }
      if (act === 'q-save') { const p = t.dataset.plan; const v = (k) => Number(document.querySelector(`[data-q=${k}][data-plan="${p}"]`).value); await api('/admin/email/quotas', { method: 'PUT', body: { plan_id: Number(p), email_monthly: v('email_monthly'), storage_mb: v('storage_mb'), verify_monthly: v('verify_monthly'), contacts: v('contacts'), whatsapp_monthly: v('whatsapp_monthly') } }); say('Plan caps saved'); return; }
      if (['ms-test', 'ms-pause', 'ms-activate', 'ms-del'].includes(act)) { const k = act.slice(3); if (k === 'del') await api(`/admin/email/managed/servers/${id}`, { method: 'DELETE' }); else await api(`/admin/email/managed/servers/${id}/${k === 'test' ? 'test' : k}`, { method: 'POST', body: {} }); h.refreshAdmin?.(); return; }
    } catch (e) { say2('err', e.message); }
  });

  return { route, adminHtml, tabs, setPath };
}
