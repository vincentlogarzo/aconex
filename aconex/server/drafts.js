'use strict';
// Saves mail to the user's Aconex Drafts. Nothing here can send: api.saveDraft only ever saves drafts.
const crypto = require('crypto');
const api = require('./api');
const { child, children, text, escapeXml } = require('./xml');

const values = (field) => children(child(field, 'SchemaValues'), 'SchemaValue').map((v) => ({ id: text(v, 'Id'), name: text(v, 'Value'), node: v }));
const names = (list) => list.map((v) => v.name).filter(Boolean);
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

function pick(list, wanted, what) {
  const hit = list.find((v) => v.name && sameName(v.name, wanted));
  if (!hit) throw new Error(`"${wanted}" is not a ${what} you can use here. Choose from: ${names(list).join('; ') || 'none available'}.`);
  return hit;
}

async function loadForm(projectId, { replyTo, forward }) {
  const base = `/api/projects/${projectId}/mail`;
  const kind = replyTo ? `${replyTo}/schema/reply` : forward ? `${forward}/schema/forward` : 'schema/creation';
  const x = await api.getXml(`${base}/${kind}`, null, api.MAIL_V2);
  return new Map(x.children.filter((f) => text(f, 'Identifier')).map((f) => [text(f, 'Identifier'), f]));
}

function isRequired(field, typeId, hasResponse) {
  const rule = child(child(field, 'Attributes'), 'EntityField');
  if (rule?.attrs.MandatoryStatus === 'MANDATORY') return true;
  if (rule?.attrs.MandatoryStatus !== 'CONDITIONAL') return false;
  return children(child(rule, 'MandatoryRules'), 'Rule').some((r) => {
    const on = text(r, 'Identifier');
    if (on === 'MailTypeId') return values(r).some((v) => v.id === typeId);
    return on === 'ResponseRequired' && hasResponse;
  });
}

// Extra fields some mail types have, set up by the project or by the user's own organisation.
async function formFields(typeNode) {
  const out = [];
  const links = children(child(typeNode, 'Links'), 'Link');
  for (const [rel, restricted] of [['mailFormFieldsSchema', false], ['restrictedFieldsSchema', true]]) {
    const href = links.find((l) => l.attrs.rel === rel)?.attrs.href;
    if (!href || !/^\/api\/[\w/-]+$/.test(href)) continue;
    const x = await api.getXml(href);
    for (const f of x.children.filter((c) => c.attrs.identifier)) {
      const spec = children(child(f, 'Specifications'), 'Specification').find((s) => s.attrs.name === 'options');
      const options = children(spec, 'Option').map((o) => text(o)).filter(Boolean);
      out.push({
        id: f.attrs.identifier,
        label: text(f, 'Label'),
        type: f.attrs.type,
        required: f.attrs.mandatory === 'true',
        hint: text(f, 'HintText'),
        options: options.length ? options : undefined,
        restricted: restricted || undefined,
      });
    }
  }
  return out;
}

async function options(projectId, a) {
  const form = await loadForm(projectId, { replyTo: a.reply_to_mail_id, forward: a.forward_mail_id });
  const types = values(form.get('MailTypeId'));
  if (!a.mail_type) return { mailTypes: names(types), next: 'Call again with the chosen mail_type to see the fields it needs.' };
  const type = pick(types, a.mail_type, 'mail type');
  const field = (key) => {
    const f = form.get(key);
    return f && { required: isRequired(f, type.id, false), options: names(values(f)) };
  };
  const attributes = [1, 2, 3, 4].filter((n) => form.has(`Attribute${n}`)).map((n) => ({ number: n, label: text(form.get(`Attribute${n}`), 'FieldName'), ...field(`Attribute${n}`) }));
  return {
    mailType: type.name,
    responseRequired: field('ResponseRequired'),
    responseDateRequired: form.has('ResponseRequiredDate') && isRequired(form.get('ResponseRequiredDate'), type.id, false),
    reasonForIssue: field('ReasonForIssue'),
    attributes: attributes.length ? attributes : undefined,
    formFields: await formFields(type.node),
  };
}

// Plain text in, simple formatting out, so line breaks survive in the Aconex editor.
function toHtml(body) {
  return body.replace(/\r\n?/g, '\n').trim().split(/\n{2,}/)
    .map((p) => `<p>${p.split('\n').map(escapeXml).join('<br/>')}</p>`).join('');
}

function dueDate(day) {
  const at = new Date(`${day}T17:00:00`); // 5 pm on this computer's clock.
  if (Number.isNaN(at.getTime())) throw new Error(`${day} is not a real date.`);
  if (at <= new Date()) throw new Error('response_date must be in the future.');
  return at.toISOString();
}

async function save(projectId, a, target, existingId) {
  const form = await loadForm(projectId, target);
  const type = pick(values(form.get('MailTypeId')), a.mail_type, 'mail type');
  const rows = [];
  const add = (tag, value) => rows.push(`<${tag}>${escapeXml(value)}</${tag}>`);
  const missing = [];
  const need = (key, label, given) => { if (!given && form.has(key) && isRequired(form.get(key), type.id, !!a.response_required)) missing.push(label); };

  // Aconex's samples list the fields in this order, so keep it.
  const given = new Map((a.attributes || []).map((v) => [v.number, v.values]));
  for (const n of [1, 2, 3, 4]) {
    const key = `Attribute${n}`;
    need(key, text(form.get(key), 'FieldName') || key, given.get(n)?.length);
    if (!given.has(n)) continue;
    if (!form.has(key)) throw new Error(`This project does not use attribute ${n} on mail.`);
    for (const v of given.get(n)) add(key, pick(values(form.get(key)), v, `value for attribute ${n}`).name);
  }
  for (const u of a.bcc || []) add('BccUserId', u);
  for (const u of a.cc || []) add('CcUserId', u);
  if (a.confidential !== undefined) add('Confidential', a.confidential);
  if (existingId) add('ExistingMailId', existingId);
  add('MailBody', toHtml(a.body));
  add('MailSubject', a.subject);
  add('MailTypeId', type.id);
  need('ReasonForIssue', 'Reason for issue', a.reason_for_issue);
  if (a.reason_for_issue) add('ReasonForIssue', pick(values(form.get('ReasonForIssue')), a.reason_for_issue, 'reason for issue').id);
  need('ResponseRequired', 'Response required', a.response_required);
  if (a.response_required) add('ResponseRequired', pick(values(form.get('ResponseRequired')), a.response_required, 'response option').id);
  need('ResponseRequiredDate', 'Response date', a.response_date);
  if (a.response_date) add('ResponseRequiredDate', dueDate(a.response_date));
  add('RichMailText', 'true');
  add('TotalAttachmentCount', 0);
  if (!a.to?.length) missing.push('To');
  for (const u of a.to || []) add('ToUserId', u);

  const known = await formFields(type.node);
  const filled = new Map((a.form_fields || []).map((f) => [f.id, f.values]));
  for (const id of filled.keys()) if (!known.some((f) => f.id === id)) throw new Error(`${type.name} has no form field with ID ${id}.`);
  for (const [tag, inner, restricted] of [['MailFormFields', 'MailFormField', false], ['RestrictedFields', 'RestrictedField', true]]) {
    const xml = known.filter((f) => !!f.restricted === restricted).flatMap((f) => {
      const vs = filled.get(f.id) || [];
      if (!vs.length && f.required) missing.push(f.label || f.id);
      return vs.map((v) => {
        const exact = f.options ? pick(f.options.map((name) => ({ name })), v, `value for ${f.label}`).name : v;
        return `<${inner} identifier="${escapeXml(f.id)}">${escapeXml(exact)}</${inner}>`;
      });
    }).join('');
    if (xml) rows.push(`<${tag}>${xml}</${tag}>`);
  }

  const boundary = `aconex-${crypto.randomUUID()}`;
  const payload = `--${boundary}\r\nContent-Type: application/vnd.aconex.mail.v3+xml\r\n\r\n<Mail>${rows.join('')}</Mail>\r\n--${boundary}--\r\n`;
  try {
    return { draftId: await api.saveDraft(projectId, target, payload, boundary), missing };
  } catch (e) {
    if (missing.length && e.code) e.message += ` These required fields are still empty: ${missing.join(', ')}.`;
    throw e;
  }
}

module.exports = { options, save };
