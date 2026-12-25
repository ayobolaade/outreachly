// Compiles tools/tokens.json (exported from the Outreachly design system) into public/tokens.css.
import { readFileSync, writeFileSync } from 'node:fs';
const t = JSON.parse(readFileSync(new URL('./tokens.json', import.meta.url), 'utf8'));
const [first, ...rest] = t.color.themes.map((x) => x.id);
const val = (tok, th) => (typeof tok.value === 'string' ? tok.value : tok.value[th] ?? tok.value[first]);
const all = [...t.color.tokens, ...(t.shadow?.tokens ?? [])];
const vars = (th, pad = '  ') => all.map((k) => `${pad}--${k.name}: ${val(k, th)};`).join('\n');
let css = `/* generated from tools/tokens.json by tools/gen-tokens.js */\n:root, [data-theme="${first}"] {\n${vars(first)}\n  color-scheme: ${first};\n}\n`;
for (const th of rest) {
  css += `@media (prefers-color-scheme: ${th}) {\n  :root:not([data-theme]) {\n${vars(th, '    ')}\n    color-scheme: ${th};\n  }\n}\n`;
  css += `[data-theme="${th}"] {\n${vars(th)}\n  color-scheme: ${th};\n}\n`;
}
const flat = (fam) => t[fam].tokens.map((k) => `  --${k.name}: ${k.value};`).join('\n');
css += `:root {\n${flat('spacing')}\n${flat('radius')}\n`;
for (const [k, v] of Object.entries(t.type.families)) css += `  --font-${k}: ${v};\n`;
css += '}\n';
writeFileSync(new URL('../public/tokens.css', import.meta.url), css);
console.log('wrote public/tokens.css');
