'use strict';
// Every link the plugin gives out is made here, and nowhere else.
//
// Mail, tested on 18 December 2026 on au1 (release 26.11.300, build 20261210.1223), for received and
// sent mail, also with a different project selected in Aconex:
//   {site}/ViewCorrespondence?Correspondence_ID={mailId}&CORRESPONDENCE_MAILBOX=1&PROJECT_ID={projectId}
// Correspondence_ID alone, as Aconex help gives it, opens an error page, and so does projectId in lower
// case. Aconex's own links add RETURN_URL and index, which only set the Back button. RETURN_URL holds the
// build number and would go stale, so both are left out.
//
// Documents: no link has been tested yet. A wrong one opens an error page, so none is given until a
// format is tested and written into documentUrl, which is kept apart from mailUrl for that reason.
const { pathToFileURL } = require('url');

const DOCUMENT_NOTE = 'Document links not yet supported';

// What Claude is told, in the server instructions and the skills.
const USE_LINKS = 'Each mail and document has a `url` that opens it in Aconex. Whenever you mention a mail or document to the user, write its number as a Markdown link to that `url`, for example [IGS--GCOR-000055](url). Never build Aconex URLs yourself: use only the `url` the tool returned. If `url` is null, link `fileUrl` if there is one, otherwise give the number without a link.';
// The same rule, shorter, for the tool descriptions.
const LINK_RULE = 'Write each mail or document number as a Markdown link to its `url`, for example [IGS--GCOR-000055](url). Never build Aconex URLs yourself. If `url` is null, link `fileUrl` if there is one, otherwise give the number without a link.';

// The user's Aconex address, such as https://au1.aconex.com, or null if it is not a plain https address.
function cleanSite(site) {
  if (typeof site !== 'string' || !site.trim()) return null;
  const s = site.trim();
  try {
    const u = new URL(/^[a-z][\w+.-]*:/i.test(s) ? s : `https://${s}`);
    return u.protocol === 'https:' && !u.username && !u.password ? u.origin : null;
  } catch { return null; }
}

const given = (v) => (typeof v === 'string' && v.trim() !== '') || (typeof v === 'number' && Number.isFinite(v));
const enc = (v) => encodeURIComponent(String(v));

// Opens one mail in Aconex. Null, never a broken link, if anything is missing.
function mailUrl(site, projectId, mailId) {
  const base = cleanSite(site);
  if (!base || !given(projectId) || !given(mailId)) return null;
  return `${base}/ViewCorrespondence?Correspondence_ID=${enc(mailId)}&CORRESPONDENCE_MAILBOX=1&PROJECT_ID=${enc(projectId)}`;
}

// Opens one document revision in Aconex. Null until a format has been tested (see the top of this file).
function documentUrl(_site, _projectId, _documentId) {
  return null;
}

// The link fields for a document: its url, or null and the reason.
function documentLinks(site, projectId, documentId) {
  const url = documentUrl(site, projectId, documentId);
  return url ? { url } : { url: null, urlNote: DOCUMENT_NOTE };
}

// A file on this computer as a file:/// link. Brackets are encoded too, so the link survives in Markdown.
function fileUrl(full) {
  if (!full) return undefined;
  return pathToFileURL(full).href.replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

// The Aconex address from the sign-in. Read when needed, because the user can sign in at any time.
function site() {
  try { return cleanSite(require('./auth').status().aconexSite); } catch { return null; }
}

module.exports = { mailUrl, documentUrl, documentLinks, fileUrl, cleanSite, site, DOCUMENT_NOTE, USE_LINKS, LINK_RULE };
