'use strict';
// A copy of a mail to open in a browser: the mail's details from Aconex on top, then
// the body as Aconex holds it. Mail HTML is written by other people, so anything in it that could run,
// or fetch from another website when the page is opened, is switched off. The page itself also forbids both.
const { decodeEntities } = require('./xml');

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const REMOTE = /^\s*(?:https?:)?\/\//i;
const REMOTE_URL = /url\(\s*(['"]?)\s*(?:https?:)?\/\//gi;
const ATTR = /([^\s=\/"'>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;
const LOADS = new Set(['src', 'background', 'poster', 'action', 'xlink:href', 'data', 'codebase', 'dynsrc', 'lowsrc']);

// `picture` turns an <img> src that is not on another website into the one to use.
function cleanTag(tag, picture) {
  const m = /^<([a-z][\w:-]*)([\s\S]*?)(\/?)>$/i.exec(tag);
  if (!m) return '';
  const name = m[1].toLowerCase();
  const out = [];
  for (const a of m[2].matchAll(ATTR)) {
    const key = a[1].toLowerCase();
    let value = a[2] === undefined ? undefined : decodeEntities(a[2].replace(/^(["'])([\s\S]*)\1$/, '$2'));
    if (key.startsWith('on') || key === 'srcset' || key === 'formaction' || key === 'http-equiv') continue;
    if (value !== undefined) {
      if (REMOTE.test(value) && LOADS.has(key)) { out.push(`data-remote-${key.replace(/\W/g, '-')}="${esc(value)}"`); continue; }
      if (name === 'img' && key === 'src') value = picture(value);
      else if (/^\s*(javascript|vbscript|data):/i.test(value)) continue;
      if (key === 'style') value = value.replace(REMOTE_URL, 'url($1about:blank#');
    }
    out.push(value === undefined ? key : `${key}="${esc(value)}"`);
  }
  return `<${name}${out.map((x) => ` ${x}`).join('')}${m[3] ? ' /' : ''}>`;
}

function cleanBody(html, picture) {
  return html
    .replace(/<(script|iframe|object|embed|applet|frameset|title)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!doctype[^>]*>|<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<\/?(script|iframe|object|embed|applet|frame|frameset|base|meta|link|html|head|body)\b[^>]*>/gi, '')
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, (_all, open, css, close) => `${open}${css.replace(REMOTE_URL, 'url($1about:blank#')}${close}`)
    .replace(/<[a-z][^>]*>/gi, (tag) => cleanTag(tag, picture));
}

const utc = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`; };
const who = (p) => [p?.name, p?.organisation].filter(Boolean).join(', ');

// rec: the library record, with url, its link in Aconex, if known. body: the mail's HTML as Aconex returned it.
// attachments: [{ name, href, note }].
function mailPage({ rec, body, attachments, picture, source }) {
  const rows = [];
  const row = (label, value, html) => { if (value) rows.push(`<tr><th>${esc(label)}</th><td>${html ? value : esc(value)}</td></tr>`); };
  row('Mail number', rec.number && (rec.url ? `<a href="${esc(rec.url)}">${esc(rec.number)}</a>` : esc(rec.number)), true);
  row('In Aconex', rec.url && `<a href="${esc(rec.url)}">${esc(rec.url)}</a>`, true);
  row('Type', rec.type);
  row('Subject', rec.subject);
  row('From', who(rec.from));
  for (const [label, type] of [['To', /^(to)?$/i], ['Cc', /^cc$/i], ['Bcc', /^bcc$/i]]) {
    row(label, (rec.to || []).filter((p) => type.test(p.type || '')).map(who).filter(Boolean).join('; '));
  }
  row('Sent', rec.date && utc(rec.date));
  row('Response due', rec.responseDue && utc(rec.responseDue));
  row('Reason for issue', rec.reason);
  row('Attributes', (rec.attributes || []).join('; '));
  for (const f of rec.formFields || []) row(f.label || 'Field', f.value);
  row('Attachments', attachments.length && `<ul>${attachments.map((x) => `<li>${x.href ? `<a href="${esc(x.href)}">${esc(x.name)}</a>` : esc(x.name)}${x.note ? ` <span class="note">(${esc(x.note)})</span>` : ''}</li>`).join('')}</ul>`, true);
  const note = `Saved from Aconex on ${esc(utc(source.retrieved))} by the Aconex plugin for Claude, from the mail exactly as Aconex returned it`
    + ` (<a href="${esc(source.href)}">${esc(source.name)}</a>, SHA-256 ${esc(source.sha256)}). The details above are laid out by the plugin.`
    + ' The body is as Aconex holds it, with scripts and pictures from other websites switched off. Aconex’s own print of this mail may look different.';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file: data:; style-src 'unsafe-inline'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>${esc([rec.number, rec.subject].filter(Boolean).join(': '))}</title>
<style>
body { font: 14px/1.45 Arial, Helvetica, sans-serif; color: #111; margin: 24px; }
table.aconex-details { border-collapse: collapse; margin-bottom: 16px; }
table.aconex-details th { text-align: left; vertical-align: top; padding: 3px 16px 3px 0; color: #444; white-space: nowrap; }
table.aconex-details td { padding: 3px 0; vertical-align: top; }
table.aconex-details ul { margin: 0; padding-left: 18px; }
table.aconex-details .note { color: #666; }
.aconex-body { border-top: 1px solid #bbb; padding-top: 12px; }
.aconex-note { border-top: 1px solid #bbb; margin-top: 24px; padding-top: 8px; color: #555; font-size: 12px; }
</style>
</head>
<body>
<table class="aconex-details">
${rows.join('\n')}
</table>
<div class="aconex-body">
${cleanBody(body, picture)}
</div>
<p class="aconex-note">${note}</p>
</body>
</html>
`;
}

module.exports = { mailPage, cleanBody };
