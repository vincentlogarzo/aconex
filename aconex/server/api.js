'use strict';
// Aconex API access. Everything here reads, except saveDraft, which saves to the user's own Drafts.
// Nothing can send mail, upload documents or change records. Keep it that way: do not export a general POST.
const fs = require('fs');
const path = require('path');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const auth = require('./auth');
const folder = require('./folder');
const cfg = require('./config');
const { parseXml, text } = require('./xml');

class AconexError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

// Aconex allows 5 requests a second per organisation, shared by all colleagues.
let gate = Promise.resolve();
function throttle() {
  const turn = gate;
  gate = turn.then(() => auth.sleep(350));
  return turn;
}

const HINTS = {
  USER_NOT_ON_PROJECT: 'Your Aconex account is not on this project.',
  ACCESS_FAILED_FOR_PROJECT: 'Your Aconex account cannot access this project.',
  API_NOT_ENABLED_FOR_PROJECT: 'API access is not enabled for this project. Ask the Aconex Org Admin or project owner.',
  MALFORMED_QUERY: 'The search query is not valid. Check quotes, brackets and field names.',
  CANNOT_DOWNLOAD_EMPTY_DOCUMENT: 'This register entry has no file attached.',
  CANNOT_DOWNLOAD_INFECTED_FILE: 'Aconex flagged this file as infected and will not release it.',
};

// Some mail services exist only as version 2. Without this header Aconex answers 404.
const MAIL_V2 = { accept: 'application/vnd.aconex.mail.v2+xml' };

async function request(method, urlPath, params, { accept = 'application/xml', timeout = 45000, contentType, body: payload } = {}) {
  const qs = params ? `?${new URLSearchParams(params).toString().replace(/\+/g, '%20')}` : '';
  let rejected;
  for (let attempt = 1; ; attempt++) {
    const token = await auth.accessToken(rejected);
    await throttle();
    const res = await fetch(`${cfg.apiUrl}${urlPath}${qs}`, {
      method,
      body: payload,
      headers: { Authorization: `Bearer ${token}`, Accept: accept, 'User-Agent': `aconex-claude-plugin/${cfg.VERSION}`, ...(contentType && { 'Content-Type': contentType }) },
      signal: AbortSignal.timeout(timeout),
    });
    if (res.ok) return res;
    const body = (await res.text()).slice(0, 20000);
    if (res.status === 401 && !rejected) { rejected = token; continue; }
    if ((res.status === 503 || res.status === 429) && attempt < 4) { await auth.sleep(1000 * 2 ** (attempt - 1)); continue; }
    let code;
    let description;
    if (body.trimStart().startsWith('<')) {
      const x = parseXml(body);
      code = text(x, 'ErrorCode');
      description = text(x, 'ErrorDescription');
    }
    throw new AconexError(`Aconex returned ${res.status}${code ? ` ${code}` : ''}. ${HINTS[code] || description || ''}`.trim(), code);
  }
}

const get = (urlPath, params, opts) => request('GET', urlPath, params, opts);

async function readXml(res) {
  const raw = await res.text();
  const body = raw.replace(/^﻿/, '').trimStart();
  if (!body.startsWith('<') || /^<(!doctype )?html/i.test(body)) {
    throw new AconexError('Aconex returned something other than data, possibly a sign-in or maintenance page. Try again later.');
  }
  const x = parseXml(body);
  Object.defineProperty(x, 'raw', { value: raw }); // Exactly as Aconex sent it, for keeping as the record.
  return x;
}

const getXml = async (urlPath, params, opts) => readXml(await get(urlPath, params, opts));

async function saveDraft(projectId, { replyTo, forward }, payload, boundary) {
  const action = replyTo ? `/${replyTo}/reply` : forward ? `/${forward}/forward` : '';
  let x;
  try {
    x = await readXml(await request('POST', `/api/projects/${projectId}/mail${action}`, { is_draft: 'true' }, { contentType: `multipart/mixed; boundary="${boundary}"`, body: payload }));
  } catch (e) {
    if (e.name === 'TimeoutError') throw new Error('Aconex took too long to respond. The draft may have been saved, so ask the user to check their Aconex Drafts before trying again.');
    throw e;
  }
  const status = x.attrs.sendStatus;
  if (status !== 'Drafted') throw new Error(`Aconex did not confirm this was saved as a draft (it answered "${status || x.name}"). Tell the user to check both Drafts and Sent in Aconex now, and do not try again.`);
  return text(x, 'NewMailId');
}

function safeName(name, fallback) {
  let n = String(name || '').replace(/[\u0000-\u001f<>:"\/\\|?*‪-‮⁦-⁩]/g, '_').replace(/[. ]+$/, '').trim();
  if (!n) n = fallback;
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = `_${n}`;
  if (n.length > 120) {
    const ext = path.extname(n).slice(0, 12);
    n = n.slice(0, 120 - ext.length) + ext;
  }
  return n;
}

function nameFromHeaders(res) {
  const cd = res.headers.get('content-disposition') || '';
  const star = /filename\*\s*=\s*utf-8''([^;]+)/i.exec(cd);
  if (star) { try { return decodeURIComponent(star[1].trim()); } catch { /* use plain filename */ } }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(cd);
  return plain ? (plain[1] ?? plain[2]).trim() : '';
}

// Files only ever land inside the project folder, whatever a caller or a file name asks for.
function targetDir(projectFolder, subfolder) {
  const root = path.join(projectFolder, folder.SAVE_IN);
  const parts = String(subfolder).split(/[\\/]+/).filter(Boolean).map((p) => safeName(p, 'folder'));
  const dir = path.join(root, ...parts);
  fs.mkdirSync(dir, { recursive: true });
  const real = fs.realpathSync(dir);
  const rel = path.relative(fs.realpathSync(projectFolder), real);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('That folder is outside the project folder.');
  return real;
}

const MAGIC = { pdf: '25504446', docx: '504b0304', xlsx: '504b0304', pptx: '504b0304', zip: '504b0304', png: '89504e47', jpg: 'ffd8ff', jpeg: 'ffd8ff', doc: 'd0cf11e0', xls: 'd0cf11e0', msg: 'd0cf11e0' };

// The Mail guide says files are base64 encoded but also calls them a binary stream.
// Decode only when the header says so, or the file is recognisable only once decoded.
function decodeIfBase64(file, name, header) {
  const size = fs.statSync(file).size;
  if (!size) return;
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(Math.min(64, size));
  fs.readSync(fd, head, 0, head.length, 0);
  fs.closeSync(fd);
  const magic = MAGIC[path.extname(name).slice(1).toLowerCase()];
  const decoded = Buffer.from(head.toString('latin1'), 'base64').toString('hex');
  const looksEncoded = magic && !head.toString('hex').startsWith(magic) && decoded.startsWith(magic);
  if (header || looksEncoded) fs.writeFileSync(file, Buffer.from(fs.readFileSync(file, 'latin1'), 'base64'));
}

async function download(urlPath, dir, fallbackName, useName) {
  const res = await get(urlPath, null, { accept: '*/*', timeout: 600000 });
  const tooBig = () => new AconexError(`File is larger than the ${cfg.maxFileBytes / 1048576} MB limit. Download it from Aconex directly.`);
  if (Number(res.headers.get('content-length')) > cfg.maxFileBytes) {
    await res.body.cancel();
    throw tooBig();
  }
  const name = safeName(useName || nameFromHeaders(res) || fallbackName, 'aconex-file');
  const part = path.join(dir, `.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.part`);
  let seen = 0;
  const limit = new Transform({
    transform(chunk, _enc, cb) {
      seen += chunk.length;
      if (seen > cfg.maxFileBytes) cb(tooBig());
      else cb(null, chunk);
    },
  });
  try {
    await pipeline(res.body ? Readable.fromWeb(res.body) : Readable.from([]), limit, fs.createWriteStream(part, { flags: 'wx' }));
    decodeIfBase64(part, name, /base64/i.test(res.headers.get('content-transfer-encoding') || ''));
    // Never overwrite: add (2), (3)... unless the same file is already there.
    const { name: stem, ext } = path.parse(name);
    const bytes = fs.statSync(part).size;
    for (let i = 1; ; i++) {
      const file = path.join(dir, i === 1 ? name : `${stem} (${i})${ext}`);
      if (!fs.existsSync(file)) {
        fs.renameSync(part, file);
        return { file, bytes };
      }
      const st = fs.statSync(file);
      if (st.isFile() && st.size === bytes && fs.readFileSync(file).equals(fs.readFileSync(part))) return { file, bytes, alreadyDownloaded: true };
    }
  } finally { fs.rmSync(part, { force: true }); }
}

module.exports = { MAIL_V2, getXml, saveDraft, download, targetDir, safeName };
