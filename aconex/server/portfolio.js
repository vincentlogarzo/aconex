'use strict';
// One folder for all projects. It holds an ordinary project folder for each Aconex project, so each
// project keeps its own library, and checks them one after another to stay within the Aconex limits.
const fs = require('fs');
const path = require('path');
const auth = require('./auth');
const api = require('./api');
const folder = require('./folder');
const library = require('./library');

const RECORD = folder.ALL_RECORD;
const DAY = 86400000;
const now = () => new Date().toISOString();

function read(dir) {
  const file = path.join(dir, RECORD);
  if (!fs.existsSync(file)) return null;
  let r;
  try { r = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { /* reported below */ }
  if (!Array.isArray(r?.projects) || r.projects.some((p) => !/^[0-9A-Za-z_-]+$/.test(p?.aconexProjectId || '') || typeof p.folder !== 'string' || typeof p.name !== 'string')) {
    throw new Error(`${RECORD} in this folder is damaged. Ask the user to confirm the projects, then set them up again with aconex_set_up_all_projects.`);
  }
  return { ...r, leftOut: Array.isArray(r.leftOut) ? r.leftOut : [] };
}

function write(dir, record) {
  const file = path.join(dir, RECORD);
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`);
  fs.renameSync(temp, file);
}

const linkOf = (dir) => { try { return folder.readRecord(dir)?.aconexProjectId; } catch { return 'damaged'; } };

// Project folders directly inside this one, by Aconex project.
function linkedInside(dir) {
  const out = new Map();
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const link = e.isDirectory() && linkOf(path.join(dir, e.name));
    if (link && link !== 'damaged' && !out.has(link)) out.set(link, e.name);
  }
  return out;
}

// The project's folder, also if it was renamed since.
function locate(dir, p) {
  const direct = path.resolve(dir, p.folder);
  if (folder.inside(direct, dir) && fs.existsSync(direct) && linkOf(direct) === p.aconexProjectId) return direct;
  const moved = linkedInside(dir).get(p.aconexProjectId);
  return moved && path.join(dir, moved);
}

function setUp(dir, available, wanted) {
  if (fs.existsSync(path.join(dir, 'aconex-project.json'))) throw new Error('This folder is already linked to one Aconex project. Use a different folder for all projects, such as the one that holds the job folders.');
  const open = available.filter((p) => p.active !== 'false');
  const choose = wanted || open.map((p) => ({ project_id: p.projectId }));
  const existing = linkedInside(dir);
  const taken = new Set();
  const plan = [];
  for (const w of choose) {
    const p = available.find((x) => x.projectId === w.project_id);
    if (!p) throw new Error(`You do not have access to an Aconex project with ID ${w.project_id}. Use aconex_list_projects.`);
    if (p.active === 'false') throw new Error(`${p.name} is archived in Aconex, so it cannot be checked.`);
    if (plan.some((x) => x.p === p)) continue;
    let name = w.folder?.trim();
    if (name) {
      const full = path.resolve(dir, name);
      const linked = fs.existsSync(full) && linkOf(full);
      if (!folder.inside(full, dir) || path.relative(dir, full) === '') throw new Error(`"${name}" is not inside this folder.`);
      if (linked && linked !== p.projectId) throw new Error(`The folder "${name}" already belongs to a different Aconex project.`);
      name = path.relative(dir, full);
    } else {
      name = existing.get(p.projectId);
      for (const option of [p.name, `${p.name} (${p.projectId})`]) {
        if (name) break;
        const n = api.safeName(option, p.projectId);
        const linked = linkOf(path.join(dir, n));
        if (!taken.has(n.toLowerCase()) && (!linked || linked === p.projectId)) name = n;
      }
    }
    if (!name || taken.has(name.toLowerCase())) throw new Error(`Give ${p.name} a folder of its own.`);
    taken.add(name.toLowerCase());
    plan.push({ p, name });
  }
  // Nothing is created until the whole plan is known to be sound.
  const projects = plan.map(({ p, name }) => {
    const full = path.join(dir, name);
    const isNew = !fs.existsSync(full);
    fs.mkdirSync(full, { recursive: true });
    if (!folder.inside(full, dir)) throw new Error(`"${name}" leads outside this folder.`);
    if (linkOf(full) !== p.projectId) folder.writeRecord(full, { aconexProjectId: p.projectId, name: p.name });
    return { aconexProjectId: p.projectId, name: p.name, folder: name.split(path.sep).join('/'), isNew };
  });
  const leftOut = open.filter((p) => !projects.some((x) => x.aconexProjectId === p.projectId));
  write(dir, { projects: projects.map(({ isNew: _isNew, ...p }) => p), leftOut: leftOut.map((p) => p.projectId) });
  return { projects: projects.map((p) => ({ project: p.name, folder: p.folder, newFolder: p.isNew })), leftOut: leftOut.map((p) => p.name) };
}

// Finds one of this folder's projects from its name, part of its name, or its ID.
function pick(dir, all, wanted) {
  const names = all.projects.map((p) => p.name).join('; ');
  if (!wanted?.trim()) throw new Error(`This folder covers several Aconex projects. Give project as one of: ${names}.`);
  const w = wanted.trim().toLowerCase();
  const exact = all.projects.filter((p) => p.aconexProjectId === wanted.trim() || p.name.toLowerCase() === w || p.folder.toLowerCase() === w);
  const hits = exact.length ? exact : all.projects.filter((p) => p.name.toLowerCase().includes(w) || p.folder.toLowerCase().includes(w));
  if (hits.length > 1) throw new Error(`"${wanted}" matches more than one project: ${hits.map((p) => p.name).join('; ')}. Give the full name.`);
  if (!hits.length) throw new Error(`This folder has no project called "${wanted}". It has: ${names}.`);
  const at = locate(dir, hits[0]);
  if (!at) throw new Error(`The folder for ${hits[0].name} is missing. Put it back, or set the projects up again with aconex_set_up_all_projects.`);
  return { dir: at, linked: folder.readRecord(at) };
}

// ---- Checking every project ----

const runs = new Map();

function report(run) {
  if (run.finished) run.delivered = true;
  const count = (state) => run.projects.filter((p) => p.state === state).length;
  return {
    running: !run.finished,
    checked: count('checked'),
    failed: count('failed') || undefined,
    notChecked: run.finished ? count('waiting') || undefined : undefined,
    of: run.projects.length,
    now: run.finished ? undefined : run.now && { project: run.now.name, ...library.status(run.now.dir).job },
    error: run.error,
    projects: run.projects.filter((p) => run.finished || p.state !== 'waiting').map(({ dir: _dir, linked: _linked, ...p }) => p),
    newOnAconex: run.newOnAconex?.length ? run.newOnAconex : undefined,
    next: run.finished
      ? (run.error ? undefined : 'Use aconex_whats_new to see what changed.')
      : 'Still working in the background while this session stays open. Call aconex_update_all_projects again to wait for it. If the session closes, start it again and it carries on from here.',
  };
}

async function checkOne(p, newFiles) {
  const before = library.meta(p.dir);
  const job = await library.finish(p.dir, p.linked, 'update');
  if (job.signIn) return job;
  Object.assign(p, { newMail: job.result.newMail, newDocumentRevisions: job.result.newDocumentRevisions, notSaved: job.result.notSaved, problems: job.problems.length || undefined });
  if (!before?.lastUpdated) p.firstLoad = true;
  if (job.error) return job;
  if (newFiles) {
    const { max_total_mb: cap = 200, ...selection } = newFiles;
    const plan = library.newFiles(p.dir, p.linked, selection);
    if (plan.files && plan.megabytes > cap) p.filesNotDownloaded = { files: plan.files, megabytes: plan.megabytes, reason: `More than the ${cap} MB limit for one project. Ask the user.` };
    else if (plan.files) {
      const d = await library.finish(p.dir, p.linked, 'files', { ...selection, only_new: true });
      p.filesDownloaded = d.result.downloaded;
      p.megabytes = d.result.megabytes;
      p.notSaved ||= d.result.notSaved;
      if (d.problems.length) p.fileProblems = d.problems.slice(0, 5);
      if (d.error) return d;
    }
  }
  return job;
}

async function updateAll(dir, all, listProjects, newFiles) {
  const key = path.resolve(dir);
  let run = runs.get(key);
  // A result nobody has seen yet is handed over instead of starting again.
  if (!run || (run.finished && (run.delivered || Date.now() - run.ended > 30 * 60000))) {
    run = { projects: all.projects.map((p) => ({ name: p.name, state: 'waiting' })), finished: false };
    runs.set(key, run);
    const current = run;
    current.promise = (async () => {
      try {
        const available = await listProjects();
        current.newOnAconex = available.filter((p) => p.active !== 'false' && !all.leftOut.includes(p.projectId) && !all.projects.some((x) => x.aconexProjectId === p.projectId)).map((p) => p.name);
        for (const [i, p] of current.projects.entries()) {
          const { aconexProjectId } = all.projects[i];
          const live = available.find((x) => x.projectId === aconexProjectId);
          const fail = (reason) => Object.assign(p, { state: 'failed', reason });
          if (!live) { fail('You no longer have access to it in Aconex.'); continue; }
          if (live.active === 'false') { Object.assign(p, { state: 'archived', reason: 'Archived in Aconex, so it was not checked.' }); continue; }
          p.dir = locate(dir, all.projects[i]);
          if (!p.dir) { fail('Its folder is missing. Put it back, or set the projects up again.'); continue; }
          current.now = p;
          let job;
          try {
            p.linked = folder.readRecord(p.dir);
            job = await checkOne(p, newFiles);
          } catch (e) { job = { error: e.message, signIn: e instanceof auth.SignInRequired }; }
          if (job.signIn) throw new auth.SignInRequired('The Aconex sign-in ran out during the check.');
          if (job.error) fail(job.error === 'fetch failed' ? 'Could not reach Aconex.' : job.error);
          else p.state = 'checked';
        }
      } catch (e) {
        current.error = e instanceof auth.SignInRequired
          ? `${e.message} Sign in again with aconex_sign_in if the user is present, then call this again. Projects already checked are saved.`
          : e.message === 'fetch failed' ? 'Could not reach Aconex. Check the internet connection, VPN or proxy.' : e.message;
      }
      current.now = undefined;
      current.ended = Date.now();
      current.finished = true;
    })();
  }
  await Promise.race([run.promise, auth.sleep(40000)]);
  return report(run);
}

// ---- What changed ----

const who = (p) => p && [p.name, p.organisation].filter(Boolean).join(', ');
const some = (list, n) => ({ list: list.slice(0, n), more: list.length > n ? list.length - n : undefined });

// Changes since the last report, or since a date. Times are when the library first noticed them,
// so something added to Aconex late is still reported.
function whatsNew(dir, linked, since, limit) {
  const meta = library.meta(dir);
  const name = linked.name;
  if (!meta?.lastUpdated) return { project: name, problem: 'Not loaded yet. Update the library first.' };
  if (library.busy(dir)) return { project: name, problem: 'Its library is still being updated. Try again when that has finished.' };
  const marker = since ? new Date(`${since}T00:00:00`).toISOString() : linked.reportedTo;
  const from = marker || new Date(Date.now() - 7 * DAY).toISOString();
  const byDate = !!since || !marker;
  const loaded = meta.firstLoaded || meta.lastUpdated;
  const isNew = (r) => (r.collected > from && r.collected > loaded) || (byDate && (r.date || '') >= from);
  const all = library.records(dir).filter((r) => !r.confidential);
  const newest = (a, b) => (b.date || '').localeCompare(a.date || '');
  const mail = all.filter((r) => r.kind === 'mail').sort(newest);
  const docs = all.filter((r) => r.kind === 'document').sort(newest);
  const link = (r) => { const { url, urlNote, fileUrl } = library.linksOf(dir, r, meta); return { url, urlNote, fileUrl }; };

  const newMail = some(mail.filter(isNew).map((r) => ({ number: r.number, ...link(r), mailId: r.mailId, type: r.type, subject: r.subject, from: who(r.from), sent: r.date, responseDue: r.responseDue, status: r.status, attachments: r.attachments?.length || undefined })), limit);
  const fresh = docs.filter(isNew);
  const groups = new Map();
  for (const r of fresh) {
    const k = JSON.stringify([r.author, r.type]);
    const g = groups.get(k) || { company: r.author, type: r.type, revisions: 0 };
    g.revisions++;
    groups.set(k, g);
  }
  const listed = some(fresh.filter((r) => r.current !== false).map((r) => ({ number: r.number, revision: r.revision, ...link(r), title: r.title, type: r.type, status: r.status, company: r.author, registered: r.date, firstIssue: !(r.version > 1) || undefined, file: library.located(dir, r.file) })), limit);
  const changes = some([...mail, ...docs].flatMap((r) => (r.statusHistory || []).filter((h) => h.noticed > from && !(r.kind === 'document' && r.current === false))
    .map((h) => ({ number: r.number, revision: r.revision, ...link(r), title: r.subject || r.title, from: h.from, to: h.to, noticed: h.noticed })))
    .sort((a, b) => b.noticed.localeCompare(a.noticed)), limit);

  // Mail with a response date that Aconex does not show as answered or closed.
  const done = /^(n\/a|responded|closed)/i;
  const soon = new Date(Date.now() + 7 * DAY).toISOString();
  const open = mail.filter((r) => r.responseDue && !r.closedOut && !done.test(r.status || ''));
  const row = (r) => ({ number: r.number, ...link(r), mailId: r.mailId, type: r.type, subject: r.subject, due: r.responseDue, status: r.status, from: who(r.from), owedBy: [...new Set((r.to || []).filter((p) => p.status && !done.test(p.status)).map((p) => p.organisation || p.name))].join('; ') || undefined });
  const overdue = open.filter((r) => r.responseDue < now()).sort((a, b) => b.responseDue.localeCompare(a.responseDue));
  const overdueRows = some(overdue.map(row), limit);

  const nothing = !newMail.list.length && !fresh.length && !changes.list.length;
  return {
    project: name,
    since: from,
    firstReport: !marker && !since ? true : undefined,
    libraryLastUpdated: meta.lastUpdated,
    nothingNew: nothing || undefined,
    newMail: newMail.list.length ? newMail.list : undefined,
    moreMail: newMail.more,
    newDocuments: fresh.length ? { revisions: fresh.length, byCompany: [...groups.values()].sort((a, b) => b.revisions - a.revisions).slice(0, 20), current: listed.list, more: listed.more } : undefined,
    statusChanges: changes.list.length ? changes.list : undefined,
    moreStatusChanges: changes.more,
    dueIn7Days: open.filter((r) => r.responseDue >= now() && r.responseDue <= soon).sort((a, b) => a.responseDue.localeCompare(b.responseDue)).map(row),
    overdue: overdue.length,
    overdueMail: overdueRows.list.length ? overdueRows.list : undefined,
    moreOverdue: overdueRows.more,
  };
}

function markReported(targets, upTo) {
  if (Number.isNaN(Date.parse(upTo)) || new Date(upTo).toISOString() !== upTo || upTo > now()) throw new Error('Use the upTo value that aconex_whats_new returned.');
  const recorded = [];
  for (const { dir } of targets) {
    const meta = library.meta(dir);
    const r = folder.readRecord(dir);
    if (!meta?.lastUpdated || (r.reportedTo && r.reportedTo >= upTo)) continue;
    folder.writeRecord(dir, { ...r, reportedTo: upTo });
    recorded.push(r.name);
  }
  return { recorded, reportedTo: upTo };
}

// Every project in the folder, with the ones whose folder is missing named separately.
function every(dir, all) {
  const targets = [];
  const missing = [];
  for (const p of all.projects) {
    const at = locate(dir, p);
    if (at) targets.push({ dir: at, linked: folder.readRecord(at) });
    else missing.push(p.name);
  }
  return { targets, missing: missing.length ? missing : undefined };
}

module.exports = { read, setUp, pick, every, updateAll, whatsNew, markReported };
