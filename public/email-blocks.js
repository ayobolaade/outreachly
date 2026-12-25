// Email block renderer. Shared by the browser editor and the server. Pure functions, no DOM.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => { const v = String(u ?? '').trim(); return /^(https?:\/\/|mailto:|tel:|#|\{\{)/i.test(v) ? v : '#'; };
const safeColor = (c, d) => (/^#[0-9a-f]{3,8}$/i.test(String(c ?? '')) ? c : d);

export const FONTS = {
  sans: 'Arial, Helvetica, sans-serif',
  serif: "Georgia, 'Times New Roman', serif",
  mono: "'Courier New', monospace",
  verdana: 'Verdana, Geneva, sans-serif',
};

/** Light markup: **bold**, *italic*, [label](url), blank line = new paragraph, newline = line break. Variables {{x}} pass through. */
export function mdLite(text) {
  const inline = (s) => esc(s)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, l, u) => `<a href="${esc(safeUrl(u.replace(/&amp;/g, '&')))}" style="color:inherit;text-decoration:underline">${l}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/\n/g, '<br>');
  return String(text ?? '').split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${inline(p)}</p>`).join('');
}

export const BLOCK_TYPES = [
  ['heading', 'Heading'], ['paragraph', 'Paragraph'], ['image', 'Image'], ['button', 'Button'], ['columns', 'Two columns'],
  ['divider', 'Divider'], ['spacer', 'Spacer'], ['social', 'Social links'], ['footer', 'Footer'], ['html', 'Custom HTML'],
  ['brandbar', 'Brand bar'], ['hero', 'Hero banner'], ['highlight', 'Highlight box'], ['details', 'Details list'], ['steps', 'Numbered steps'],
];

export function defaultBlock(type) {
  return ({
    heading: { type, text: 'Your headline', align: 'left', size: 28, color: '#1c1b29' },
    paragraph: { type, text: 'Write your message here. Use {{first_name | default: "there"}} to greet people by name.', align: 'left' },
    image: { type, src: '', alt: '', link: '', width: 560 },
    button: { type, label: 'Learn more', url: 'https://', color: '#6d28d9', align: 'center' },
    columns: { type, left: 'Left column text', right: 'Right column text' },
    divider: { type, color: '#e5e5ea' },
    spacer: { type, height: 24 },
    social: { type, links: [{ name: 'Instagram', url: 'https://' }, { name: 'X', url: 'https://' }, { name: 'Facebook', url: 'https://' }] },
    footer: { type, text: 'Your business name, your address' },
    html: { type, html: '<p>Custom HTML</p>' },
    brandbar: { type, text: 'Your business', bg: '#1c1b29', color: '#ffffff', align: 'left' },
    hero: { type, eyebrow: 'New', title: 'Your big message', text: 'One short line that explains it.', label: 'Learn more', url: 'https://', bg: '#6d28d9', color: '#ffffff', btnBg: '#ffffff', btnColor: '#6d28d9', align: 'center' },
    highlight: { type, big: 'CODE20', caption: 'Use this code at checkout', bg: '#f5f3ff', color: '#6d28d9', border: '#c4b5fd' },
    details: { type, rows: [{ k: 'Date', v: 'Saturday, 12 December' }, { k: 'Time', v: '4:00 pm' }, { k: 'Place', v: 'Lagos' }] },
    steps: { type, items: [{ title: 'First step', text: 'Say what to do first.' }, { title: 'Second step', text: 'Then this.' }, { title: 'Third step', text: 'And finally this.' }], color: '#6d28d9' },
  })[type];
}

const pad = (inner, bg = '') => `<tr><td style="padding:8px 32px;${bg ? `background:${bg};` : ''}">${inner}</td></tr>`;
const bgOf = (b) => (b.bg ? safeColor(b.bg, '') : '');

function renderBlock(b, theme) {
  const font = FONTS[theme.font] ?? FONTS.sans;
  const al = ['left', 'center', 'right'].includes(b.align) ? b.align : 'left';
  switch (b.type) {
    case 'heading': return pad(`<h1 style="margin:0;font:700 ${Math.min(48, Math.max(14, Number(b.size) || 28))}px/1.25 ${font};color:${safeColor(b.color, '#1c1b29')};text-align:${al}">${esc(b.text).replace(/\n/g, '<br>')}</h1>`, bgOf(b));
    case 'paragraph': return pad(`<div style="font:16px/1.6 ${font};color:${safeColor(b.color, '#3a3a4a')};text-align:${al}">${mdLite(b.text)}</div>`, bgOf(b));
    case 'image': {
      if (!b.src) return '';
      const w = Math.min(600, Math.max(40, Number(b.width) || 560));
      const img = `<img src="${esc(safeUrl(b.src))}" alt="${esc(b.alt)}" width="${w}" style="display:block;max-width:100%;height:auto;border:0;margin:0 auto">`;
      return pad(b.link ? `<a href="${esc(safeUrl(b.link))}">${img}</a>` : img);
    }
    case 'button': return pad(`<table role="presentation" align="${al}" style="margin:${al === 'center' ? '0 auto' : '0'}"><tr><td style="background:${safeColor(b.color, '#6d28d9')};border-radius:8px"><a href="${esc(safeUrl(b.url))}" style="display:inline-block;padding:14px 28px;font:700 16px ${font};color:#ffffff;text-decoration:none">${esc(b.label)}</a></td></tr></table>`);
    case 'columns': return pad(`<table role="presentation" width="100%"><tr><td class="stack" width="50%" valign="top" style="padding-right:8px;font:16px/1.6 ${font};color:#3a3a4a">${mdLite(b.left)}</td><td class="stack" width="50%" valign="top" style="padding-left:8px;font:16px/1.6 ${font};color:#3a3a4a">${mdLite(b.right)}</td></tr></table>`, bgOf(b));
    case 'divider': return pad(`<hr style="border:0;border-top:1px solid ${safeColor(b.color, '#e5e5ea')};margin:8px 0">`);
    case 'spacer': return `<tr><td style="height:${Math.min(120, Math.max(4, Number(b.height) || 24))}px;line-height:1px;font-size:1px">&nbsp;</td></tr>`;
    case 'social': return pad(`<div style="text-align:center;font:600 14px ${font}">${(b.links ?? []).filter((l) => l.url && l.url !== 'https://').map((l) => `<a href="${esc(safeUrl(l.url))}" style="color:#4a90e2;text-decoration:none;margin:0 8px">${esc(l.name)}</a>`).join('')}</div>`);
    case 'footer': return pad(`<div style="font:12px/18px ${font};color:${safeColor(b.color, '#6b6b7a')};text-align:center;border-top:1px solid ${bgOf(b) ? 'rgba(255,255,255,.2)' : '#e5e5ea'};padding-top:16px">${esc(b.text).replace(/\n/g, '<br>')}<br><a href="{{unsubscribe_url}}" style="color:${safeColor(b.color, '#6b6b7a')}">Unsubscribe</a></div>`, bgOf(b));
    case 'html': return pad(String(b.html ?? ''));
    case 'brandbar': return `<tr><td style="background:${safeColor(b.bg, '#1c1b29')};padding:18px 32px;text-align:${al};font:800 18px ${font};letter-spacing:.5px;color:${safeColor(b.color, '#ffffff')}">${b.logo ? `<img src="${esc(safeUrl(b.logo))}" alt="${esc(b.text)}" height="36" style="height:36px;width:auto;border:0;vertical-align:middle;margin-right:10px">` : ''}${b.logo && b.hideName ? '' : esc(b.text)}</td></tr>`;
    case 'hero': {
      const fg = safeColor(b.color, '#ffffff');
      return `<tr><td style="background:${safeColor(b.bg, '#6d28d9')};padding:44px 32px;text-align:${al};font-family:${font};color:${fg}">${b.eyebrow ? `<div style="font:700 12px ${font};letter-spacing:2px;text-transform:uppercase;opacity:.85;margin-bottom:12px">${esc(b.eyebrow)}</div>` : ''}<h1 style="margin:0 0 12px;font:800 34px/1.15 ${font};color:${fg}">${esc(b.title).replace(/\n/g, '<br>')}</h1>${b.text ? `<div style="font:17px/1.55 ${font};color:${fg};opacity:.92;margin:0 0 ${b.label ? 24 : 0}px">${esc(b.text)}</div>` : ''}${b.label ? `<table role="presentation" align="${al}" style="margin:${al === 'center' ? '0 auto' : '0'}"><tr><td style="background:${safeColor(b.btnBg, '#ffffff')};border-radius:8px"><a href="${esc(safeUrl(b.url))}" style="display:inline-block;padding:14px 30px;font:700 16px ${font};color:${safeColor(b.btnColor, '#6d28d9')};text-decoration:none">${esc(b.label)}</a></td></tr></table>` : ''}</td></tr>`;
    }
    case 'highlight': return pad(`<table role="presentation" width="100%" style="margin:8px 0"><tr><td style="background:${safeColor(b.bg, '#f5f3ff')};border:2px dashed ${safeColor(b.border, '#c4b5fd')};border-radius:12px;padding:24px;text-align:center;font-family:${font}"><div style="font:800 34px/1.1 ${font};letter-spacing:3px;color:${safeColor(b.color, '#6d28d9')}">${esc(b.big)}</div>${b.caption ? `<div style="font:14px/1.5 ${font};color:#4b4b5c;margin-top:8px">${esc(b.caption)}</div>` : ''}</td></tr></table>`);
    case 'details': return pad(`<table role="presentation" width="100%" style="margin:8px 0;border-top:1px solid #e5e5ea">${(b.rows ?? []).map((r) => `<tr><td style="padding:12px 0;border-bottom:1px solid #e5e5ea;font:600 13px ${font};color:#6b6b7a;width:32%;text-transform:uppercase;letter-spacing:.6px">${esc(r.k)}</td><td style="padding:12px 0;border-bottom:1px solid #e5e5ea;font:600 16px ${font};color:#1c1b29">${esc(r.v)}</td></tr>`).join('')}</table>`);
    case 'steps': return pad(`<table role="presentation" width="100%">${(b.items ?? []).map((it, i) => `<tr><td valign="top" width="44" style="padding:10px 0"><div style="width:32px;height:32px;border-radius:16px;background:${safeColor(b.color, '#6d28d9')};color:#ffffff;text-align:center;font:700 15px/32px ${font}">${i + 1}</div></td><td valign="top" style="padding:10px 0;font-family:${font}"><div style="font:700 16px ${font};color:#1c1b29">${esc(it.title)}</div><div style="font:15px/1.5 ${font};color:#4b4b5c">${esc(it.text)}</div></td></tr>`).join('')}</table>`);
    default: return '';
  }
}

export function renderBlocks(blocks, theme = {}) {
  const bg = safeColor(theme.bg, '#f4f4f8');
  const font = FONTS[theme.font] ?? FONTS.sans;
  const preview = theme.preview ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(theme.preview)}</div>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>@media (max-width:620px){.stack{display:block!important;width:100%!important;padding:0 0 12px!important}.wrap{width:100%!important}}</style></head><body style="margin:0;padding:0;background:${bg};font-family:${font}">${preview}<table role="presentation" width="100%" style="background:${bg}"><tr><td align="center" style="padding:24px 12px"><table role="presentation" class="wrap" width="600" style="width:600px;max-width:100%;background:#ffffff;border-radius:12px;overflow:hidden;border-collapse:separate">${(blocks ?? []).map((b) => renderBlock(b, theme)).join('')}</table></td></tr></table></body></html>`;
}
