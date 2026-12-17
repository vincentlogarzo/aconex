'use strict';
// Turns Aconex mail into plain records. Shared by the tools and the library.
const api = require('./api');
const { child, children, text, htmlToText } = require('./xml');

// Projects can switch fields off, and asking for one that is off fails the whole search.
async function search(path, params, fields, basicFields) {
  try {
    return { x: await api.getXml(path, { ...params, return_fields: fields }) };
  } catch (e) {
    if (e.code !== 'INVALID_RESULT_SET_FIELD') throw e;
    return {
      x: await api.getXml(path, { ...params, return_fields: basicFields }),
      note: 'Some fields are not enabled on this project, so only basic details are shown. Missing details are unknown, not empty.',
    };
  }
}

const person = (n) => n && { name: text(n, 'Name'), organisation: text(n, 'OrganizationName'), type: text(n, 'DistributionType'), status: text(n, 'Status') };

const withId = (n) => n && { userId: text(n, 'UserId'), ...person(n) };

function attributes(mail) {
  const v = [1, 2, 3, 4]
    .flatMap((i) => children(child(child(mail, `Attribute${i}`), 'AttributeTypeNames'), 'AttributeTypeName'))
    .map((t) => text(t)).filter(Boolean);
  return v.length ? v : undefined;
}

function attachmentsOf(mail) {
  return (child(mail, 'Attachments')?.children || []).map((n) => {
    if (n.name === 'MailAttachment') {
      return { kind: 'mail', mailId: text(n, 'MailId'), mailNo: text(n, 'MailNo'), subject: text(n, 'Subject'), from: text(n, 'FromName'), organisation: text(n, 'FromOrg'), sent: text(n, 'SentDate') };
    }
    return {
      kind: n.name === 'RegisteredDocumentAttachment' ? 'document' : 'file',
      attachmentId: n.attrs.attachmentId || n.attrs.AttachmentId,
      fileName: text(n, 'FileName'),
      bytes: Number(text(n, 'FileSize')) || undefined,
      documentNo: text(n, 'DocumentNo'),
      revision: text(n, 'Revision'),
      title: text(n, 'Title'),
      status: text(n, 'Status'),
      revisionDate: text(n, 'RevisionDate'),
      registeredAs: text(n, 'RegisteredAs'), // The document's ID in the register.
    };
  });
}

const mailPath = (a) => `/api/projects/${a.project_id}/mail/${a.mail_id}`;
const getMail = (a) => api.getXml(mailPath(a), null, api.MAIL_V2);

const recipientsOf = (m) => children(child(m, 'ToUsers'), 'Recipient').map(withId);

function mailRecord(m) {
  const due = child(m, 'ResponseRequired');
  const fields = [...children(child(m, 'MailFormFields'), 'MailFormField'), ...children(child(m, 'RestrictedFields'), 'RestrictedField')]
    .filter((f) => text(f, 'Value')).map((f) => ({ label: text(f, 'Label'), value: text(f, 'Value') }));
  return {
    mailId: m.attrs.MailId,
    mailNo: text(m, 'MailNo'),
    subject: text(m, 'Subject'),
    type: text(m, 'CorrespondenceType'),
    sent: text(m, 'SentDate'),
    status: text(m, 'Status'),
    reason: text(m, 'ReasonForIssue'),
    confidential: /^(1|true)$/i.test(text(m, 'ConfidentialFlag') || text(m, 'Confidential') || '') || undefined,
    responseDue: text(due, 'ResponseRequiredDate'),
    responseMessage: text(due, 'ResponseRequiredMessage'),
    from: withId(child(m, 'FromUserDetails')),
    to: recipientsOf(m),
    threadId: text(m, 'ThreadId'),
    threadFirstMailNo: text(m, 'ReferenceNumber'),
    attributes: attributes(m),
    formFields: fields.length ? fields : undefined,
    attachments: attachmentsOf(m),
    body: htmlToText(text(m, 'MailData') || ''),
  };
}

module.exports = { search, person, withId, attachmentsOf, mailPath, getMail, mailRecord, recipientsOf };
