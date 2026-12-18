'use strict';
// The Excel register: every detail held about documents, their revisions, mail attachments and mail.
const { workbook } = require('./xlsx');
const { isTransmittal } = require('./transmittals');

const megabytes = (b) => (b ? Math.round(b / 1048576 * 100) / 100 : undefined);
const yesNo = (v) => (v === undefined ? undefined : v ? 'Yes' : 'No');
const ext = (name) => /\.([A-Za-z0-9]{1,8})$/.exec(name || '')?.[1].toLowerCase();
const who = (p) => p && [p.name, p.organisation].filter(Boolean).join(', ');
const col = (title, width, get, type) => ({ title, width, get, type });
const sheet = (name, columns, list) => ({ name, columns, rows: list.map((r) => columns.map((c) => c.get(r))) });
const order = new Intl.Collator('en', { numeric: true });
const compare = (a, b) => order.compare(a || '', b || '');

const KIND = { file: 'File', document: 'Register document', mail: 'Attached mail' };
// A number that opens the mail or document in Aconex, when the library has a link for it.
const linkTo = (text, href) => ({ text, href });

function build(records, meta) {
  const all = [...records.values()];
  const docs = all.filter((r) => r.kind === 'document' && !r.confidential);
  const mail = all.filter((r) => r.kind === 'mail' && !r.confidential).sort((a, b) => compare(b.date, a.date));

  // Revisions of one document share a tracking ID.
  const families = new Map();
  const familyKey = (d) => d.trackingId || `number:${d.number}`;
  for (const d of docs) {
    if (!families.has(familyKey(d))) families.set(familyKey(d), []);
    families.get(familyKey(d)).push(d);
  }
  for (const f of families.values()) f.sort((a, b) => (a.version || 0) - (b.version || 0) || compare(a.date, b.date));
  const family = (d) => families.get(familyKey(d));
  const latest = (d) => family(d)[family(d).length - 1];
  const next = (d) => family(d)[family(d).indexOf(d) + 1];

  // Which transmittals delivered each revision, including those left out of the library.
  const sentWith = new Map();
  const deliver = (id, number) => { if (!sentWith.has(id)) sentWith.set(id, new Set()); sentWith.get(id).add(number); };
  for (const m of mail.filter(isTransmittal)) for (const x of m.attachments || []) if (x.inRegister) deliver(x.inRegister, m.number);
  const ignored = Object.values(meta.ignoredTransmittals || {});
  for (const t of ignored) for (const id of t.documents || []) deliver(id, t.number);

  const custom = [...new Set(docs.flatMap((d) => Object.keys(d.custom || {})))].sort(compare);
  const documentColumns = [
    col('Document no', 28, (d) => linkTo(d.number, d.url), 'url'),
    col('Title', 50, (d) => d.title),
    col('Revision', 10, (d) => d.revision),
    col('Version', 9, (d) => d.version, 'number'),
    col('Current revision', 17, (d) => yesNo(d.current)),
    col('Revisions held', 15, (d) => family(d).length, 'number'),
    col('Status', 20, (d) => d.status),
    col('Type', 18, (d) => d.type),
    col('Discipline', 18, (d) => d.discipline),
    col('Created by', 28, (d) => d.author),
    col('Revision date', 15, (d) => d.revisionDate, 'date'),
    col('Registered or modified', 23, (d) => d.date, 'datetime'),
    col('Date created', 14, (d) => d.dateCreated, 'date'),
    col('Superseded by', 15, (d) => next(d)?.revision),
    col('Superseded on', 17, (d) => next(d)?.date, 'datetime'),
    col('Sheet size', 12, (d) => d.printSize),
    col('File name', 46, (d) => d.fileName),
    col('File type', 11, (d) => d.fileType || ext(d.fileName)),
    col('Size (MB)', 11, (d) => megabytes(d.bytes), 'number'),
    col('Delivered by transmittal', 30, (d) => [...(sentWith.get(d.id) || [])].join('; ')),
    col('Package no', 13, (d) => d.packageNumber),
    col('Review status', 15, (d) => d.reviewStatus),
    col('Review source', 15, (d) => d.reviewSource),
    col('Markups', 10, (d) => d.markups, 'number'),
    col('Marked up on', 17, (d) => d.markupDate, 'datetime'),
    col('Comments', 30, (d) => d.comments),
    ...custom.map((name) => col(name, 20, (d) => d.custom?.[name])),
    col('Modified by (user ID)', 22, (d) => d.modifiedBy),
    col('Downloaded file', 34, (d) => d.file, 'link'),
    col('Document ID', 22, (d) => d.documentId),
    col('Tracking ID', 22, (d) => d.trackingId),
  ];
  const ordered = [...docs].sort((a, b) => compare(a.number, b.number) || (b.version || 0) - (a.version || 0));
  const current = ordered.filter((d) => d.current !== false);

  const attachments = mail.flatMap((m) => (m.attachments || []).map((x) => ({ m, x, d: x.inRegister && records.get(x.inRegister) })));
  const attachmentColumns = [
    col('Mail no', 24, ({ m }) => linkTo(m.number, m.url), 'url'),
    col('Mail type', 24, ({ m }) => m.type),
    col('Mail subject', 44, ({ m }) => m.subject),
    col('Mail sent', 17, ({ m }) => m.date, 'datetime'),
    col('From', 34, ({ m }) => who(m.from)),
    col('Attachment type', 18, ({ x }) => KIND[x.kind]),
    col('File name', 46, ({ x }) => x.fileName || (x.kind === 'mail' ? x.mailNo : undefined)),
    col('File type', 11, ({ x }) => ext(x.fileName)),
    col('Size (MB)', 11, ({ x }) => megabytes(x.bytes), 'number'),
    col('Document no', 28, ({ x, d }) => linkTo(x.documentNo, x.url || d?.url), 'url'),
    col('Title', 44, ({ x }) => x.title || (x.kind === 'mail' ? x.subject : undefined)),
    col('Revision attached', 18, ({ x }) => x.revision),
    col('Revision date', 15, ({ x }) => x.revisionDate, 'date'),
    col('Document status', 18, ({ x }) => x.status),
    col('In register', 12, ({ x }) => (x.kind === 'document' ? yesNo(!!x.inRegister) : undefined)),
    col('Latest revision', 16, ({ d }) => d && !d.confidential ? latest(d).revision : undefined),
    col('Still current', 13, ({ d }) => d && yesNo(d.current)),
    col('Downloaded file', 34, ({ x, d }) => x.file || d?.file, 'link'),
    col('Mail page (local)', 26, ({ m }) => m.htmlPath || m.textPath, 'link'),
    col('Attachment ID', 22, ({ x }) => x.attachmentId || x.mailId),
    col('Mail ID', 14, ({ m }) => m.mailId),
  ];

  const mailColumns = [
    col('Mail no', 24, (m) => linkTo(m.number, m.url), 'url'),
    col('Type', 24, (m) => m.type),
    col('Subject', 50, (m) => m.subject),
    col('Sent', 17, (m) => m.date, 'datetime'),
    col('From', 34, (m) => who(m.from)),
    col('To', 60, (m) => (m.to || []).map(who).join('; ')),
    col('Status', 14, (m) => m.status),
    col('Response due', 15, (m) => m.responseDue, 'date'),
    col('Closed out', 13, (m) => m.closedOut?.date, 'date'),
    col('Reason for issue', 20, (m) => m.reason),
    col('First mail in thread', 24, (m) => m.threadFirstMailNo),
    col('Attachments', 13, (m) => (m.attachments || []).length, 'number'),
    col('Mail page (local)', 26, (m) => m.htmlPath || m.textPath, 'link'),
    col('Mail ID', 14, (m) => m.mailId),
    col('Thread ID', 14, (m) => m.threadId),
  ];

  const updated = meta.lastUpdated && new Date(meta.lastUpdated).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' });
  const about = [
    ['Aconex project', meta.project],
    ['Last updated', updated],
    ['Current documents', current.length],
    ['Document revisions', docs.length],
    ['Mail attachments', attachments.length],
    ['Mail', mail.length],
    ['Transmittals left out', `${ignored.length}. They only delivered documents, which are on the document sheets. "Delivered by transmittal" names them.`],
    ['Confidential items left out', all.filter((r) => r.confidential).length],
    ['Using this file', 'It is rebuilt at every library update, so keep your own notes in another file. Close it before updating.'],
    ['Times', 'Local time of the computer that made this file.'],
    ['Links', `${docs.some((d) => d.url) ? 'Mail and document numbers open them' : 'Mail numbers open the mail'} in Aconex. "Mail page (local)" and "Downloaded file" open the copies in this folder.`],
  ];
  return workbook([
    sheet('Documents', documentColumns, current),
    sheet('All revisions', documentColumns, ordered),
    sheet('Mail attachments', attachmentColumns, attachments),
    sheet('Mail', mailColumns, mail),
    { name: 'About', plain: true, columns: [{ title: 'Item', width: 28, type: 'wrap' }, { title: 'Detail', width: 90, type: 'wrap' }], rows: about },
  ]);
}

module.exports = { build };
