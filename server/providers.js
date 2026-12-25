import { smtpProvider } from './smtp.js';
/** Channel providers. Each exposes send({to, body, subject, template, useName, name}) -> {ok, id?, error?}. */

export function mockProvider(label = 'mock') {
  const log = [];
  return {
    name: label, log,
    async send(m) { log.push(m); return { ok: true, id: `${label}-${log.length}` }; },
  };
}

/** Official WhatsApp Business Platform (Cloud API). Marketing broadcasts must use an approved template. */
export function whatsappCloud({ token, phoneId, fetchFn = fetch, version = 'v21.0', lang = 'en' }) {
  return {
    name: 'whatsapp-cloud',
    async send({ to, body, template, useName, name, mediaUrl, mediaType, mediaCaption, pollOptions }) {
      // The Cloud API has no native "poll" message type (that's a consumer-app-only feature). Tappable reply
      // buttons are the closest thing it does support, so a campaign with quick-reply options sends as buttons, not a real poll.
      const payload = pollOptions?.length
        ? { messaging_product: 'whatsapp', to, type: 'interactive', interactive: { type: 'button', body: { text: body },
            action: { buttons: pollOptions.slice(0, 3).map((t, i) => ({ type: 'reply', reply: { id: `opt_${i}`, title: t.slice(0, 20) } })) } } }
        : mediaUrl
        ? { messaging_product: 'whatsapp', to, type: mediaType || 'image', [mediaType || 'image']: { link: mediaUrl, ...(mediaType !== 'audio' ? { caption: mediaCaption || body } : {}) } }
        : template
        ? { messaging_product: 'whatsapp', to, type: 'template', template: {
            name: template, language: { code: lang },
            ...(useName ? { components: [{ type: 'body', parameters: [{ type: 'text', text: name }] }] } : {}) } }
        : { messaging_product: 'whatsapp', to, type: 'text', text: { body } };
      try {
        const res = await fetchFn(`https://graph.facebook.com/${version}/${phoneId}/messages`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, error: String(j?.error?.message ?? `HTTP ${res.status}`).slice(0, 300) };
        return { ok: true, id: j?.messages?.[0]?.id };
      } catch (e) {
        return { ok: false, error: String(e.message ?? e).slice(0, 300) };
      }
    },
  };
}

/** Card payments via Paystack. A customer never types a card number into this app: Paystack hosts
 * that page, and we only ever see a reference and, once Paystack confirms it, the amount paid. */
export function paystackProvider({ secretKey, fetchFn = fetch }) {
  const call = async (path, init) => {
    try {
      const res = await fetchFn(`https://api.paystack.co${path}`, { ...init, headers: { authorization: `Bearer ${secretKey}`, 'content-type': 'application/json', ...init?.headers } });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || j?.status === false) return { ok: false, error: String(j?.message ?? `HTTP ${res.status}`).slice(0, 300) };
      return { ok: true, data: j.data };
    } catch (e) { return { ok: false, error: String(e.message ?? e).slice(0, 300) }; }
  };
  return {
    name: 'paystack',
    async initialize({ email, amountKobo, reference, callbackUrl, metadata }) {
      const r = await call('/transaction/initialize', { method: 'POST', body: JSON.stringify({ email, amount: amountKobo, reference, callback_url: callbackUrl, metadata }) });
      return r.ok ? { ok: true, authorizationUrl: r.data.authorization_url, reference: r.data.reference } : r;
    },
    async verify(reference) {
      const r = await call(`/transaction/verify/${encodeURIComponent(reference)}`);
      return r.ok ? { ok: true, status: r.data.status, amountKobo: r.data.amount, reference: r.data.reference } : r;
    },
  };
}

/** No Paystack secret key configured: checkout and verify routes report this plainly instead of a card form that can never work. */
export function mockPaystack(label = 'paystack-mock') {
  const txs = new Map();
  return {
    name: label,
    async initialize({ email, amountKobo, reference, metadata }) {
      txs.set(reference, { status: 'success', amountKobo, email, metadata });
      return { ok: true, authorizationUrl: `https://mock-paystack.test/pay/${reference}`, reference };
    },
    async verify(reference) {
      const t = txs.get(reference);
      if (!t) return { ok: false, error: 'Transaction not found.' };
      return { ok: true, status: t.status, amountKobo: t.amountKobo, reference };
    },
  };
}

export function providersFromEnv(env = process.env) {
  const whatsapp = env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_ID
    ? whatsappCloud({ token: env.WHATSAPP_TOKEN, phoneId: env.WHATSAPP_PHONE_ID })
    : mockProvider('whatsapp-mock');
  const email = env.SMTP_HOST && env.SMTP_FROM
    ? smtpProvider({ host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 587), user: env.SMTP_USER, pass: env.SMTP_PASS, from: env.SMTP_FROM })
    : mockProvider('email-mock');
  const paystack = env.PAYSTACK_SECRET_KEY ? paystackProvider({ secretKey: env.PAYSTACK_SECRET_KEY }) : null;
  return { whatsapp, email, paystack };
}
