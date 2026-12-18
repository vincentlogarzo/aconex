'use strict';
// Decides whether a transmittal only delivers documents. Those are left out of the library, because
// the documents are in the register anyway. When in doubt the mail is kept: losing an instruction
// such as "this drawing is no longer in use" is worse than keeping a mail nobody needs.

const GREETING = /^(hi|hello|hey|dear|all|team|good (morning|afternoon|evening)|morning|afternoon|to whom it may concern)\b[^.!?]{0,60}$/i;
const NAMES = /^[A-Z][\w'’-]*(( and | & |, ?| )[A-Z][\w'’-]*){0,4} ?,$/; // "Jo," or "Jo and Al,"
const POLITE = /^(please )?(don['’]?t|do not|feel free)\b.{0,20}\b(hesitate|contact)\b|^(should|if) you (have|need|require)\b.{0,60}\b(contact|let (me|us) know|hesitate|call)\b[^?]*$|^please let (me|us) know if you have any (questions|queries|issues)\b.{0,10}$/i;
const SIGN_OFF = /^((kind|best|warm|many) )?(regards|thanks|thank you|thankyou|wishes|cheers)\b.{0,30}$|^(yours|your) (faithfully|sincerely|truly)\b|^sincerely\b/i;
const DISCLAIMER = /^(important( note| notice)?:?$|disclaimer\b|confidential(ity)?\b|this (e-?mail|message|communication)\b|please consider the environment)/i;
const CONTACT = /(\+\d[\d ()-]{6,})|\b(tel|ph|phone|mob|mobile|fax|t|m|e|w)\s*[:+]|\b0\d[\d ]{7,}\b|\S+@\S+\.\S+|\bwww\.|https?:\/\/|\b(street|road|avenue|level \d+|suite \d+|po box)\b.*\b\d{4,6}\b/i;
const POSTSCRIPT = /^(p\.?\s?s|n\.?\s?b)\b/im;
const QUOTED = /^(from|sent|subject|to):\s|^-{3,}\s*original|\bwrote:$/im;

// "Please find attached the drawings", "Transmitting area plans issued on 7 May", "Uploading the 30% CD set".
const DELIVERS = /\b(attach\w*|enclos\w*|transmit\w*|upload\w*|issued|issuing|submitt\w*|submission|forwarding|provided|find|see|for your (information|records|use|reference)|fyi|as requested)\b/i;
// Anything that asks, instructs, decides or explains a change is a real message.
const SAYS_MORE = /\?|\b(confirm|comment\w*|advi[sc]e|respon\w*|reply|feedback|review and|please review|approval|approve|reject\w*|note|noting|however|but|just|only|rearrang\w*|because|due to|chang\w*|amend\w*|revis(e|es|ed|ions? (to|of|include))|updat(es|ed) to|updates?:|supersed\w*|no longer|replac\w*|delet\w*|remov\w*|withdraw\w*|void|hold|not|must|should|shall|need\w*|requir\w*|ensure|action|urgent\w*|outstanding|pending|missing|exclud\w*|includ(es|ing) the following|summary|assum\w*|propos\w*|recommend\w*|instruct\w*|agreed|discuss\w*|meeting|comply|complian\w*|deadline|by (monday|tuesday|wednesday|thursday|friday|cob|close))\b/i;

function message(body) {
  const lines = [];
  for (const raw of body.split('\n')) {
    const line = raw.replace(/[\t ]+/g, ' ').trim();
    if (!line) continue;
    if ((SIGN_OFF.test(line) && !SAYS_MORE.test(line)) || DISCLAIMER.test(line)) break;
    lines.push(line);
  }
  // Without a sign-off, the signature runs up to the contact details, and a name line sits just above them.
  const contact = lines.findIndex((l) => CONTACT.test(l));
  if (contact >= 0) {
    let end = contact;
    while (end > 0 && lines[end - 1].split(' ').length <= 6 && !/[.:;,]$/.test(lines[end - 1]) && !DELIVERS.test(lines[end - 1]) && !SAYS_MORE.test(lines[end - 1])) end--;
    lines.length = end;
  }
  return lines.filter((l) => !GREETING.test(l) && !NAMES.test(l));
}

// A forward or reply holds earlier mail under a block of From, Sent, To and Subject lines.
const HEADER = /^[ \t>]*From:[^\n]*\n(?:[^\n]*\n){0,12}?[ \t>]*Subject:[^\n]*(?:\n|$)/gim;

// Every layer must only deliver. One instruction further down is enough to keep the mail.
const onlyDelivers = (body) => body.replace(/\r\n/g, '\n').replace(/^-{3,}.*$/gm, '').split(HEADER).every(layerDelivers);

function layerDelivers(body) {
  if (QUOTED.test(body) || POSTSCRIPT.test(body)) return false;
  const sentences = message(body).flatMap((l) => l.split(/(?<=[.!?])\s+(?=[A-Z])/)).filter((s) => /\w/.test(s) && !(s.length < 150 && POLITE.test(s.replace(/^Please /, 'please '))));
  return sentences.every((s) => s.length <= 200 && DELIVERS.test(s) && !SAYS_MORE.test(s));
}

// Some people put the instruction in the subject and leave the mail empty.
const SUBJECT_SAYS = /\?|\b(no longer|not (for|to)|do not|supersed\w*|void|withdr\w*|cancel\w*|delet\w*|remov\w*|replac\w*|in lieu|hold|stop|urgent\w*|response|respond|action|required|confirm\w*|clarif\w*|rfi|instruction|variation|rejected|approved|approval)\b/i;

const isTransmittal = (rec) => /transmittal/i.test(rec.type || '');

// Every attachment must be covered elsewhere, or leaving the mail out would lose it.
// A loose file never is, even image001.png: that is often a screenshot, not a signature logo.
function covered(x) {
  if (x.kind === 'document') return !!x.inRegister;
  if (x.kind === 'mail') return /transmit/i.test(x.mailNo || '');
  return false;
}

function canIgnore(rec, body) {
  return isTransmittal(rec) && !SUBJECT_SAYS.test(rec.subject || '') && !rec.responseDue && !(rec.attachments || []).some((x) => x.file)
    && (rec.attachments || []).every(covered) && onlyDelivers(body);
}

module.exports = { canIgnore, isTransmittal, onlyDelivers };
