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

export function providersFromEnv(env = process.env) {
  const whatsapp = env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_ID
    ? whatsappCloud({ token: env.WHATSAPP_TOKEN, phoneId: env.WHATSAPP_PHONE_ID })
    : mockProvider('whatsapp-mock');
  const email = env.SMTP_HOST && env.SMTP_FROM
    ? smtpProvider({ host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 587), user: env.SMTP_USER, pass: env.SMTP_PASS, from: env.SMTP_FROM })
    : mockProvider('email-mock');
  return { whatsapp, email };
}
