'use strict';
// Small, tolerant XML reader for Aconex responses. No DTD or external entity support, by design.

const NAMED = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', bull: '•', hellip: '…', deg: '°' };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e) => {
    if (e[0] === '#') {
      const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    return Object.hasOwn(NAMED, e) ? NAMED[e] : all;
  });
}

function parseXml(xml) {
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<\/([^\s>]+)\s*>|<([^\s\/>]+)((?:\s+[^\s=\/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(xml))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) {
      // Close back to the matching element, so one malformed tag cannot corrupt the rest.
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].name === m[2]) { stack.length = i; break; }
      }
    } else if (m[3]) {
      const node = { name: m[3], attrs: {}, children: [], text: '' };
      for (const a of (m[4] || '').matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        node.attrs[a[1]] = decodeEntities(a[2] ?? a[3]);
      }
      top.children.push(node);
      if (!m[5]) stack.push(node);
    } else if (m[6]) top.text += decodeEntities(m[6]);
  }
  return root.children[0] || root;
}

const child = (n, name) => n && n.children.find((c) => c.name === name);
const children = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const text = (n, name) => {
  const c = name ? child(n, name) : n;
  const t = c ? c.text.trim() : '';
  return t || undefined;
};

// Generic conversion, dropping empty values.
function toObject(n) {
  const out = { ...n.attrs };
  for (const c of n.children) {
    const v = c.children.length || Object.keys(c.attrs).length ? toObject(c) : c.text.trim();
    if (v === '' || (typeof v === 'object' && !Object.keys(v).length)) continue;
    if (Object.hasOwn(out, c.name)) out[c.name] = [].concat(out[c.name], v);
    else out[c.name] = v;
  }
  const t = n.text.trim();
  if (t) {
    if (!Object.keys(out).length) return t;
    out.text = t;
  }
  return out;
}

// Leaves out control characters that XML does not allow.
const escapeXml = (v) => String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 200);
// Text inside [ ] in Markdown, so brackets in a name cannot end it early.
const bracketed = (s) => oneLine(s).replace(/[\\[\]]/g, '\\$&');

// The file name a picture refers to: cid:image001.png@01DB... and .../image001.png both give image001.png.
function imageName(src) {
  const s = String(src || '').trim();
  if (!s || /^data:/i.test(s)) return '';
  let name = s.replace(/^cid:/i, '').split(/[?#]/)[0].split('/').pop();
  if (/^cid:/i.test(s)) name = name.replace(/@[^@]*$/, '');
  try { name = decodeURIComponent(name); } catch { /* keep it as written */ }
  return oneLine(name);
}

// Where a picture was, for text that cannot hold it.
function imageMarker({ src = '', alt, title }) {
  const name = oneLine(alt || title) || imageName(src) || 'picture in the mail';
  let host = '';
  if (/^https?:/i.test(src)) { try { host = `, linked from ${new URL(src).hostname}`; } catch { /* not a usable address */ } }
  return `[image: ${bracketed(name)}${host}]`;
}

function imageAttrs(s) {
  const out = {};
  for (const a of s.matchAll(/([^\s=\/"']+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) out[a[1].toLowerCase()] = decodeEntities(a[2] ?? a[3] ?? a[4]);
  return out;
}

// Each picture becomes a marker where it stood, so the text still shows one was there.
// `image` gets the picture's src, alt and title, and returns the text to put in its place.
function htmlToText(html, image = imageMarker) {
  const pictures = [];
  return decodeEntities(
    html
      .replace(/\u0001/g, '')
      .replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<img\b([^>]*)>/gi, (_all, attrs) => `\u0001${pictures.push(attrs) - 1}\u0001`)
      .replace(/<\/t[dh]\s*>/gi, '\t')
      .replace(/<li\b[^>]*>/gi, '\n- ')
      .replace(/<br\s*\/?>|<\/(p|div|tr|li|h[1-6]|table)\s*>/gi, '\n')
      .replace(/<\/?[a-z][^>]*>/gi, '')
  ).replace(/\r/g, '').replace(/[  ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
    .replace(/\u0001(\d+)\u0001/g, (_all, i) => image(imageAttrs(pictures[i])));
}

module.exports = { parseXml, child, children, text, toObject, decodeEntities, htmlToText, imageName, imageMarker, bracketed, oneLine, escapeXml };
