'use strict';
const auth = require('./auth');
const api = require('./api');
const folder = require('./folder');
const drafts = require('./drafts');
const fs = require('fs');
const path = require('path');
const library = require('./library');
const portfolio = require('./portfolio');
const { search, person, attachmentsOf, mailPath, getMail, mailRecord } = require('./records');
const { child, children, text, toObject } = require('./xml');
const links = require('./links');

const { LINK_RULE } = links;

const NOT_LINKED = 'This folder is not linked to an Aconex project yet. If the user\'s request did not clearly name the project, ask them which one before anything else and wait for the answer. Then find it with aconex_list_projects, confirm it with the user, and call aconex_link_project. If the user wants one folder for several projects, use aconex_set_up_all_projects instead.';
function notLinked(dir) {
  const s = folder.suggestion(dir);
  return s ? `${NOT_LINKED} Suggest keeping the Aconex files in ${s}: when confirming the project, ask the user to agree to that folder too, then call aconex_link_project with create_aconex_folder set to true, which creates it if needed and links it. If they prefer ${dir} itself, link it as it is. If they name another place, give it as project_folder.` : NOT_LINKED;
}

const id = { type: 'string', pattern: '^[0-9A-Za-z_-]+$' };
const mailId = { ...id, description: 'mailId from aconex_search_mail, aconex_read_thread or aconex_waiting_on_me.' };
const userIds = (description) => ({ type: 'array', items: id, maxItems: 100, description });
const date = (description) => ({ type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description });
const paging = {
  page: { type: 'integer', minimum: 1, description: 'Page number, default 1.' },
  page_size: { type: 'integer', enum: [25, 50, 100], description: 'Results per page, default 50.' },
};
const subfolder = { type: 'string', maxLength: 200, description: 'Optional folder name inside docs or mail to save in, for example "2026-12-16".' };

function realDate(d) {
  if (d && (Number.isNaN(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d)) throw new Error(`${d} is not a real date.`);
  return d;
}

function buildQuery(field, a) {
  realDate(a.from_date);
  realDate(a.to_date);
  if (a.from_date && a.to_date && a.from_date > a.to_date) throw new Error('from_date is after to_date.');
  const parts = [];
  if (a.from_date || a.to_date) {
    const compact = (d) => d.replace(/-/g, '');
    parts.push(`${field}:[${compact(a.from_date || '1990-01-01')} TO ${compact(a.to_date || '2099-12-31')}]`);
  }
  const q = a.query?.trim();
  if (q) parts.push(parts.length ? `(${q})` : q);
  return parts.join(' AND ');
}

const pageInfo = (x, a) => ({
  total: Number(x.attrs.TotalResults || 0),
  page: Number(x.attrs.CurrentPage || a.page || 1),
  totalPages: Number(x.attrs.TotalPages || 1),
});

async function mailTypes(projectId) {
  const x = await api.getXml(`/api/projects/${projectId}/mail/schema/search`, null, api.MAIL_V2);
  const field = x.children.find((f) => text(f, 'Identifier') === 'corrtypeid');
  return children(child(field, 'SchemaValues'), 'SchemaValue').map((v) => ({ id: text(v, 'Id'), name: text(v, 'Value') })).filter((v) => v.id && v.name);
}

// Aconex searches mail types by ID, and the names and IDs differ between projects.
async function mailTypeQuery(projectId, names) {
  const types = await mailTypes(projectId);
  const ids = names.flatMap((n) => {
    const hits = types.filter((t) => t.name.toLowerCase() === n.trim().toLowerCase());
    if (!hits.length) throw new Error(`This project has no mail type called "${n}". It has: ${types.map((t) => t.name).join(', ') || 'none listed'}.`);
    return hits.map((t) => t.id);
  });
  return `corrtypeid:(${[...new Set(ids)].join(' OR ')})`;
}

function oneTarget(a) {
  if ([a.reply_to_mail_id, a.forward_mail_id, a.draft_id].filter(Boolean).length > 1) throw new Error('Give only one of reply_to_mail_id, forward_mail_id and draft_id.');
}

// Keeps what was just fetched. A problem here must not lose the answer the user asked for.
async function keep(a, fn) {
  try { await library.remember(a.folder, { aconexProjectId: a.project_id, name: folder.readRecord(a.folder).name }, fn); } catch (e) { process.stderr.write(`Library: ${e.message}\n`); }
}

// Download one at a time and stop before Claude's tool time limit, reporting what is left.
// Each file comes back with fileUrl, and with the links of the mail or document it belongs to (it.links).
async function downloadAll(items, dir) {
  const started = Date.now();
  const out = { folder: dir, downloaded: [], failed: [], remaining: [] };
  for (const it of items) {
    if (it.have) { out.downloaded.push({ id: it.id, ...it.links, file: it.have, fileUrl: links.fileUrl(it.have), alreadyInLibrary: true }); continue; }
    if (Date.now() - started > 40000) { out.remaining.push(it.id); continue; }
    try {
      const got = await api.download(it.path, it.dir || dir, it.name, it.useName);
      out.downloaded.push({ id: it.id, ...it.links, ...got, fileUrl: links.fileUrl(got.file) });
      if (it.save) await it.save(got);
    } catch (e) {
      if (e instanceof auth.SignInRequired) throw e;
      out.failed.push({ id: it.id, fileName: it.name, reason: e.message });
    }
  }
  if (out.remaining.length) out.note = 'Time limit reached. Call again with the remaining IDs.';
  return out;
}

const TASKS = {
  'responserequired-OVERDUE': 'Mail response overdue',
  'responserequired-OUTSTANDING': 'Mail response due',
  'responserequiredtransmittal-OVERDUE': 'Transmittal response overdue',
  'responserequiredtransmittal-OUTSTANDING': 'Transmittal response due',
  awaitingapproval: 'Mail waiting for my approval',
  awaitingreview: 'Document review waiting for me',
};

async function taskCounts(projectId) {
  const x = await api.getXml('/api/tasks/count', projectId && { projectid: projectId });
  const types = children(x, 'Feature').flatMap((f) => children(f, 'Type'));
  return Object.keys(TASKS).map((type) => ({ type, count: Number(types.find((t) => t.attrs.typeName === type)?.attrs.totalCount || 0) })).filter((t) => t.count);
}

const named = (counts) => Object.fromEntries(counts.map((c) => [TASKS[c.type], c.count]));

async function waitingOn(linked) {
  const site = links.site();
  const counts = await taskCounts(linked.aconexProjectId);
  const items = [];
  for (const { type, count } of counts) {
    let got = 0;
    for (let page = 1; got < count && page <= 8; page++) {
      const x = await api.getXml(`/api/projects/${linked.aconexProjectId}/tasks`, { task_type: type, page_number: page }); // Oracle's guide says POST, but Aconex only answers GET.
      const list = children(x, 'Task');
      got += list.length;
      for (const t of list) {
        const o = Object.fromEntries(t.children.map((c) => [c.name.toLowerCase(), text(c)]));
        items.push({ waitingFor: TASKS[type], number: o.referencelabel, url: links.mailUrl(site, linked.aconexProjectId, o.mailid), mailId: o.mailid, subject: o.description, from: o.assignedbyorg || o.assignedbyuser, step: o.stepname, created: o.creationdate, due: o.duedate });
      }
      if (list.length < 25) break;
    }
  }
  items.sort((x, y) => (x.due || '9').localeCompare(y.due || '9'));
  const total = counts.reduce((n, c) => n + c.count, 0);
  const reviews = items.some((i) => i.waitingFor === TASKS.awaitingreview);
  return {
    project: linked.name,
    counts: named(counts),
    items,
    note: items.length < total ? `Showing ${items.length} of ${total}.` : undefined,
    next: reviews ? 'For a document review, aconex_search_workflows with its workflow number shows the documents, and aconex_download_workflow_files saves them. Reviewing and approving are done in Aconex.' : undefined,
  };
}

// Workflows are read only here: reviewing and approving are done in Aconex.
const WORKFLOW = { accept: 'application/vnd.aconex.workflow.v1+xml' };
const WORKFLOW_ORG = { assigned_to_us: 'assigned-to/us', assigned_to_others: 'assigned-to/others', initiated_by_us: 'initiated-by/us', initiated_by_others: 'initiated-by/others' };
const workflowNumbers = (description) => ({ type: 'array', items: { type: 'string', pattern: '^[0-9A-Za-z_-]{1,40}$' }, minItems: 1, maxItems: 10, description });
const who = (n) => text(n, 'Name') && `${text(n, 'Name')}${text(n, 'OrganizationName') ? ` (${text(n, 'OrganizationName')})` : ''}`;

// One result is one document at one step of a workflow.
const workflowOf = (w) => ({
  workflowId: w.attrs.WorkflowId,
  number: text(w, 'WorkflowNumber'),
  name: text(w, 'WorkflowName'),
  template: text(w, 'WorkflowTemplate'),
  status: text(w, 'WorkflowStatus'),
  step: text(w, 'StepName'),
  stepStatus: text(w, 'StepStatus'),
  stepOutcome: text(w, 'StepOutcome'),
  assignees: children(child(w, 'Assignees'), 'Assignee').map(who).filter(Boolean),
  initiator: who(child(w, 'Initiator')) || undefined,
  reviewer: who(child(w, 'Reviewer')) || undefined,
  reasonForIssue: text(w, 'ReasonForIssue'),
  dateIn: text(w, 'DateIn'),
  due: text(w, 'DateDue'),
  originalDue: text(w, 'OriginalDueDate') !== text(w, 'DateDue') ? text(w, 'OriginalDueDate') : undefined,
  completed: text(w, 'DateCompleted'),
  daysLate: Number(text(w, 'DaysLate')) || undefined,
  comments: text(w, 'Comments'),
  document: {
    number: text(w, 'DocumentNumber'),
    revision: text(w, 'DocumentRevision'),
    title: text(w, 'DocumentTitle'),
    version: text(w, 'DocumentVersion'),
    trackingId: text(w, 'DocumentTrackingId'),
    fileName: text(w, 'FileName'),
    fileSize: Number(text(w, 'FileSize')) || undefined,
  },
  parentWorkflowId: text(w, 'ParentWorkflowId'),
  supplierPackage: text(w, 'RelatedSupplierDocumentPackage'),
});
const workflowsIn = (x) => children(child(x, 'SearchResults'), 'Workflow').map(workflowOf);

// A workflow gives the document's number, tracking ID and version, but not the register DocumentId
// that a download needs, so find that revision in the register.
async function registerIdOf(projectId, doc) {
  const { x } = await search(`/api/projects/${projectId}/register`, {
    search_type: 'PAGED', page_size: 50, page_number: 1, show_document_history: 'true', sanitizeInvalidXmlCharacters: 'true',
    search_query: `docno:"${doc.number.replace(/["\\]/g, '\\$&')}"`,
  }, 'docno,revision,versionnumber,trackingid,filename', 'docno,revision,filename');
  const same = (d) => (doc.trackingId && text(d, 'TrackingId')
    ? text(d, 'TrackingId') === doc.trackingId && text(d, 'VersionNumber') === doc.version
    : text(d, 'DocumentNumber') === doc.number && text(d, 'Revision') === doc.revision);
  return children(child(x, 'SearchResults'), 'Document').find(same)?.attrs.DocumentId;
}

async function listProjects() {
  return children(child(await api.getXml('/api/projects'), 'SearchResults'), 'Project').map((p) => ({
    projectId: text(p, 'ProjectId'),
    name: text(p, 'ProjectName'),
    shortName: text(p, 'ProjectShortName'),
    code: text(p, 'ProjectCode'),
    owner: text(p, 'ProjectOwnerOrganizationName'),
    active: p.attrs.Active,
    access: p.attrs.AccessLevel,
  }));
}

// Details of the mails in a thread, found with as few requests as possible.
async function threadDetails(projectId, threadNo) {
  const out = new Map();
  for (const box of ['inbox', 'sentbox']) {
    const { x } = await search(`/api/projects/${projectId}/mail`,
      { mail_box: box, search_type: 'PAGED', page_size: 100, page_number: 1, sort_field: 'sentdate', sort_direction: 'DESC', search_query: `inreftomailno:"${threadNo.replace(/["\\]/g, '')}"` },
      'docno,subject,sentdate,fromUserDetails,corrtypeid', 'docno,subject,sentdate,fromUserDetails');
    for (const m of children(child(x, 'SearchResults'), 'Mail')) out.set(m.attrs.MailId, m);
  }
  return out;
}

const tools = [
  {
    name: 'aconex_status',
    title: 'Check Aconex connection',
    local: true,
    needs: 'nothing',
    description: 'Show whether the user is signed in to Aconex, as whom and until when, which project folder is attached, and which Aconex project it is linked to.',
    props: {},
    folderInput: true,
    run: async (a) => {
      const { dir, all, checked } = await folder.find(a.project_folder);
      if (!dir && a.project_folder) return { ...auth.status(), projectFolder: null, problem: folder.refused(a.project_folder, all[0].problem) };
      if (!dir) {
        return { ...auth.status(), projectFolder: null, foldersChecked: checked, foldersNotUsed: all.length ? all : undefined, next: folder.NO_FOLDER };
      }
      let many;
      let project;
      try { many = portfolio.read(dir); } catch (e) { return { ...auth.status(), projectFolder: dir, problem: e.message }; }
      if (many) return { ...auth.status(), allProjectsFolder: dir, projects: many.projects.map((p) => p.name), next: 'Give project, by name, to the tools that work on one project. Unless the request is about all projects, if it did not clearly name one, ask the user which project before anything else and wait for the answer.' };
      try { project = folder.readRecord(dir); } catch (e) { return { ...auth.status(), projectFolder: dir, problem: e.message }; }
      return {
        ...auth.status(),
        projectFolder: dir,
        downloadFolder: path.join(dir, folder.SAVE_IN),
        linkedProject: project ? { projectId: project.aconexProjectId, name: project.name } : null,
        suggestedFolder: project ? undefined : folder.suggestion(dir) || undefined,
        next: project
          ? `Working on ${project.name}. Unless the user's request named this project, say so at the start of your reply. If it named a different project, stop and ask which they mean.`
          : notLinked(dir),
      };
    },
  },
  {
    name: 'aconex_sign_in',
    title: 'Sign in to Aconex',
    write: true,
    needs: 'nothing',
    description: "Open the Aconex sign-in page in the user's browser. The first time, a setup page on their own computer asks for the Client ID. Call this straight away, without asking first, whenever another tool says sign-in is required and the user is present. Never use it in a scheduled run. The user types their password or client secret in the browser; never ask for either in chat, and never use one that appears in chat.",
    props: { change_connection: { type: 'boolean', description: 'Set true only when the user wants to switch to a different Client ID, or entered the wrong one.' } },
    run: async (a) => {
      const p = await auth.startSignIn(a.change_connection);
      const r = await Promise.race([p.done, auth.sleep(40000)]);
      if (!r) return { signedIn: false, waiting: true, message: 'Waiting for the user to finish signing in. If no browser opened, give them this link. Then call aconex_status.', link: p.url };
      if (r.error) throw new Error(r.error);
      return { signedIn: true, user: r.session.user, aconexSite: r.session.site };
    },
  },
  {
    name: 'aconex_list_projects',
    title: 'List Aconex projects',
    needs: 'folder',
    description: 'List the Aconex projects the user can access, with their IDs. Used to link a folder to its project.',
    props: { name_contains: { type: 'string', description: 'Optional filter on project name, short name or code.' } },
    run: async (a) => {
      let list = await listProjects();
      const f = a.name_contains?.toLowerCase();
      if (f) list = list.filter((p) => [p.name, p.shortName, p.code].some((v) => v?.toLowerCase().includes(f)));
      return { count: list.length, projects: list };
    },
  },
  {
    name: 'aconex_link_project',
    title: 'Link this folder to an Aconex project',
    write: true,
    needs: 'folder',
    description: 'Link the attached project folder to one Aconex project. Every other Aconex tool then uses that project. Confirm the project with the user first, unless they named it clearly.',
    props: {
      project_id: { ...id, description: 'projectId from aconex_list_projects.' },
      replace: { type: 'boolean', description: 'Set true only when the user asks to switch this folder to a different Aconex project.' },
      create_aconex_folder: { type: 'boolean', description: 'Set true only after the user agreed to it: link the Aconex folder instead of the job folder, creating it if needed. That is project_folder (or the attached folder) itself if it is named Aconex, otherwise an Aconex subfolder inside it.' },
    },
    required: ['project_id'],
    run: async (a) => {
      if (portfolio.read(a.folder)) throw new Error('This folder covers several projects. Use aconex_set_up_all_projects to change which ones.');
      let current = null;
      try { current = folder.readRecord(a.folder); } catch (e) { if (!a.replace) throw e; }
      if (current && current.aconexProjectId !== a.project_id && !a.replace) throw new Error(`This folder is already linked to ${current.name}. Use a separate folder for each Aconex project.`);
      const p = (await listProjects()).find((x) => x.projectId === a.project_id);
      if (!p) throw new Error('You do not have access to an Aconex project with that ID. Use aconex_list_projects.');
      const other = library.belongsToOther(a.folder, a.project_id);
      if (other) throw new Error(`The library in this folder belongs to ${other}. Use a separate folder for each Aconex project.`);
      const existing = current?.aconexProjectId === a.project_id ? current : {};
      folder.writeRecord(a.folder, { ...existing, aconexProjectId: p.projectId, name: p.name });
      return { linked: true, projectFolder: a.folder, project: p.name };
    },
  },
  {
    name: 'aconex_library_status',
    title: 'Check the project library',
    local: true,
    description: 'Show what the project library holds, when it was last updated, and the progress of a running update or download.',
    props: {},
    across: async (a, { targets, missing }) => ({
      projects: targets.map((t) => { const s = library.status(t.dir); return { project: t.linked.name, lastUpdated: s.lastUpdated || null, reportedTo: t.linked.reportedTo, mail: s.mail, currentDocuments: s.currentDocuments, filesDownloaded: s.filesDownloaded, problems: s.problems, running: s.job?.running || undefined }; }),
      missing,
    }),
    run: async (a) => library.status(a.folder),
  },
  {
    name: 'aconex_set_up_all_projects',
    title: 'Set up one folder for all Aconex projects',
    write: true,
    needs: 'folder',
    description: 'Make the attached folder cover several Aconex projects, each with its own subfolder and library, so one session or scheduled task can check them all. Leave out projects to include every active one. Job folders already inside the attached folder are used if they are linked, or if given here. Show the user the list of projects first and get their agreement. Call it again with the full list to change which projects are included; nothing is deleted.',
    props: {
      projects: {
        type: 'array',
        minItems: 1,
        maxItems: 200,
        items: { type: 'object', properties: { project_id: { ...id, description: 'projectId from aconex_list_projects.' }, folder: { type: 'string', maxLength: 200, description: 'Optional existing job folder to use, relative to the attached folder.' } }, required: ['project_id'], additionalProperties: false },
        description: 'Which projects to include. Default: every active project.',
      },
    },
    run: async (a) => ({ ...portfolio.setUp(a.folder, await listProjects(), a.projects), next: 'Load them with aconex_update_all_projects. The first load can take a few minutes for each project.' }),
  },
  {
    name: 'aconex_update_all_projects',
    title: 'Update every project library',
    write: true,
    needs: 'folder',
    description: 'In an all-projects folder, update the library of every project, one after another to stay within the Aconex limits. One project failing does not stop the others. Continues in the background, so call it again until running is false. Files are not downloaded unless new_files is given.',
    props: {
      new_files: {
        type: 'object',
        properties: {
          include: { type: 'array', items: { type: 'string', enum: ['mail_attachments', 'documents'] }, minItems: 1, maxItems: 2, description: 'Which files to collect.' },
          document_types: { type: 'array', items: { type: 'string', maxLength: 100 }, minItems: 1, maxItems: 50, description: 'Only documents of these types. A type that a project does not use is ignored.' },
          disciplines: { type: 'array', items: { type: 'string', maxLength: 100 }, minItems: 1, maxItems: 50, description: 'Only documents of these disciplines.' },
          max_total_mb: { type: 'integer', minimum: 1, description: 'For each project, download nothing and report it if the new files are larger than this in total. Default 200.' },
        },
        required: ['include'],
        additionalProperties: false,
        description: 'Also download files that arrived since each project was first loaded. Give this only when the user, or a scheduled task they set up, asked for files.',
      },
    },
    run: async (a) => {
      const all = portfolio.read(a.folder);
      if (!all) throw new Error('This folder is not set up for all projects. Use aconex_set_up_all_projects, or aconex_update_library for a single project.');
      return portfolio.updateAll(a.folder, all, listProjects, a.new_files);
    },
  },
  {
    name: 'aconex_whats_new',
    title: 'See what changed in Aconex',
    write: true,
    local: true,
    description: 'From the project library, list new mail, new documents and revisions, status changes, and responses due or overdue since the last report. In an all-projects folder it covers every project unless project is given. Update first with aconex_update_library or aconex_update_all_projects. Once the report is saved, call it again with reported_up_to so the next report starts from there. ' + LINK_RULE,
    props: {
      since: date('Report from this date instead of from the last report, YYYY-MM-DD.'),
      reported_up_to: { type: 'string', maxLength: 30, description: 'After the report is saved: the upTo value from this tool. Records that everything up to then has been reported.' },
    },
    across: async (a, { targets, missing }) => {
      if (a.reported_up_to) return portfolio.markReported(targets, a.reported_up_to);
      const upTo = new Date().toISOString();
      const found = targets.map((t) => portfolio.whatsNew(t.dir, t.linked, realDate(a.since), 15));
      return { upTo, nothingNew: found.filter((p) => p.nothingNew).map((p) => ({ project: p.project, overdue: p.overdue, dueIn7Days: p.dueIn7Days.length })), projects: found.filter((p) => !p.nothingNew), missing, note: 'Long lists are cut to 15. Give project to see more of one.' };
    },
    run: async (a) => {
      const linked = folder.readRecord(a.folder);
      if (a.reported_up_to) return portfolio.markReported([{ dir: a.folder }], a.reported_up_to);
      return { upTo: new Date().toISOString(), ...portfolio.whatsNew(a.folder, linked, realDate(a.since), 100) };
    },
  },
  {
    name: 'aconex_update_library',
    title: 'Update the project library',
    write: true,
    description: 'Collect mail text and document register details that are not in the project library yet, recheck statuses, and rebuild the timeline and the Excel register (current documents, all revisions, mail attachments, mail). Transmittals that only deliver documents are left out, because those documents are in the register. The first run on a large project can take many minutes and continues in the background. It does not download files: use aconex_collect_files for that. Mail and documents marked confidential in Aconex are left out.',
    props: {},
    run: async (a) => library.update(a.folder, folder.readRecord(a.folder)),
  },
  {
    name: 'aconex_collect_files',
    title: 'Download files into the project library',
    write: true,
    description: 'Download mail attachments and register documents into the project library, skipping files already there. First call it without start to see how many files and how large, and tell the user. Start only once they agree, or when a scheduled task they set up says which files to collect. ' + LINK_RULE,
    props: {
      include: { type: 'array', items: { type: 'string', enum: ['mail_attachments', 'documents'] }, minItems: 1, maxItems: 2, description: 'Which files to collect.' },
      document_types: { type: 'array', items: { type: 'string', maxLength: 100 }, minItems: 1, maxItems: 50, description: 'Only documents of these types, for example ["Report", "Specification"].' },
      disciplines: { type: 'array', items: { type: 'string', maxLength: 100 }, minItems: 1, maxItems: 50, description: 'Only documents of these disciplines.' },
      words: { type: 'string', maxLength: 200, description: 'Only files whose number, title, subject or file name has all these words.' },
      from_date: date('Only mail or revisions dated on or after, YYYY-MM-DD.'),
      include_superseded: { type: 'boolean', description: 'Also download superseded revisions. Default false.' },
      max_file_mb: { type: 'integer', minimum: 1, description: 'Leave out larger files. Default and maximum 500.' },
      start: { type: 'boolean', description: 'Set true to download. Leave out to see the count and size first.' },
    },
    required: ['include'],
    run: async ({ folder: dir, project_id: _p, ...a }) => library.collectFiles(dir, folder.readRecord(dir), a),
  },
  {
    name: 'aconex_search_library',
    title: 'Search the project library',
    local: true,
    description: 'Search everything already collected for this project, without contacting Aconex. Use this before searching Aconex. Covers mail text, titles, numbers and file names, not the contents of downloaded files. For a chronology, set oldest_first or read timeline.csv in the acx-data folder. ' + LINK_RULE,
    props: {
      words: { type: 'string', maxLength: 300, description: 'All of these must appear. Put exact phrases in double quotes.' },
      kind: { type: 'string', enum: ['mail', 'document'], description: 'Default both.' },
      type: { type: 'string', maxLength: 100, description: 'Part of the mail or document type, for example RFI or Specification.' },
      organisation: { type: 'string', maxLength: 100, description: 'Part of a company name, as sender, recipient or author.' },
      status: { type: 'string', maxLength: 100, description: 'Part of the status, for example Overdue.' },
      from_date: date('On or after, YYYY-MM-DD, in UTC.'),
      to_date: date('On or before, YYYY-MM-DD, in UTC.'),
      include_superseded: { type: 'boolean', description: 'Include superseded document revisions. Default false.' },
      oldest_first: { type: 'boolean', description: 'Default false: newest first.' },
      page: { type: 'integer', minimum: 1, description: 'Page number, default 1.' },
    },
    across: async (a, { targets, missing }) => {
      const found = targets.filter((t) => library.meta(t.dir)).map((t) => { const { found: n, results } = library.find(t.dir, a); return { project: t.linked.name, found: n, results: results.slice(0, 10) }; }).filter((p) => p.found);
      return { projects: found, missing, note: 'Shows up to 10 results for each project. Give project to see all of them. Searches mail text, titles and file names, not the contents of downloaded files.' };
    },
    run: async (a) => library.find(a.folder, a),
  },
  {
    name: 'aconex_waiting_on_me',
    title: 'See what is waiting on me in Aconex',
    needs: 'folder',
    description: 'List what Aconex says the user still has to respond to, approve or review on this project, with due dates. Items may already be answered but not closed out in Aconex, so check the thread before calling one unanswered. Set all_projects to true for counts across every project. ' + LINK_RULE,
    props: { all_projects: { type: 'boolean', description: 'Give counts for each Aconex project instead of the details for this one. Default false.' } },
    project: true,
    across: async (a, { targets, missing }) => {
      const projects = [];
      for (const t of targets) {
        const { items, ...rest } = await waitingOn(t.linked);
        if (items.length) projects.push({ ...rest, items: items.slice(0, 25), more: items.length > 25 ? items.length - 25 : undefined });
      }
      return { projects, missing, note: 'Projects with nothing waiting are left out. Give project for the full list of one.' };
    },
    run: async (a) => {
      if (a.all_projects) {
        const projects = [];
        for (const p of (await listProjects()).filter((x) => x.active !== 'false')) {
          const counts = await taskCounts(p.projectId);
          if (counts.length) projects.push({ project: p.name, ...named(counts) });
        }
        return { projects, note: 'Projects with nothing waiting are left out.' };
      }
      const linked = folder.readRecord(a.folder);
      if (!linked) throw new Error(`${NOT_LINKED} Or set all_projects to true for counts only.`);
      return waitingOn(linked);
    },
  },
  {
    name: 'aconex_list_mail_types',
    title: 'List Aconex mail types',
    description: 'List the mail types set up on a project, such as Request For Information. Use the names in aconex_search_mail.',
    props: {},
    run: async (a) => ({ mailTypes: (await mailTypes(a.project_id)).map((t) => t.name) }),
  },
  {
    name: 'aconex_search_mail',
    title: 'Search Aconex mail',
    description: 'Search one mailbox in one project, newest first. Returns details without the message body. Inbox and sentbox must be searched separately. threadFirstMailNo is the first mail in the thread, not necessarily the mail being answered. Use aconex_read_thread to see a whole thread. Dates are in UTC. ' + LINK_RULE,
    props: {
      mailbox: { type: 'string', enum: ['inbox', 'sentbox'], description: 'Default inbox.' },
      from_date: date('Sent on or after, YYYY-MM-DD.'),
      to_date: date('Sent on or before, YYYY-MM-DD.'),
      mail_types: { type: 'array', items: { type: 'string', maxLength: 100 }, minItems: 1, maxItems: 20, description: 'Optional exact mail type names from aconex_list_mail_types, for example ["Request For Information"].' },
      query: { type: 'string', maxLength: 1000, description: 'Optional Lucene query. Fields: subject, corrdata (body), docno (mail number), fromuserfullname, fromtradingname, touserfullname, totradingname, inreftomailno. Example: subject:"site access" AND fromtradingname:Majestic*' },
      ...paging,
    },
    run: async (a) => {
      const params = { mail_box: a.mailbox || 'inbox', search_type: 'PAGED', page_size: a.page_size || 50, page_number: a.page || 1, sort_field: 'sentdate', sort_direction: 'DESC' };
      const typeQuery = a.mail_types && await mailTypeQuery(a.project_id, a.mail_types);
      const q = [typeQuery, buildQuery('sentdate', a)].filter(Boolean).map((p, _i, all) => (all.length > 1 ? `(${p})` : p)).join(' AND ');
      if (q) params.search_query = q;
      const { x, note } = await search(`/api/projects/${a.project_id}/mail`, params,
        'docno,subject,sentdate,fromUserDetails,mailRecipients,corrtypeid,reasonforissueid,responsedate,tostatusid,inreftomailno,allAttachmentCount',
        'docno,subject,sentdate,fromUserDetails');
      const site = links.site();
      return {
        mailbox: params.mail_box,
        ...pageInfo(x, a),
        note,
        mail: children(child(x, 'SearchResults'), 'Mail').map((m) => {
          const to = children(child(m, 'ToUsers'), 'Recipient');
          const count = text(m, 'AllAttachmentCount');
          return {
            mailId: m.attrs.MailId,
            mailNo: text(m, 'MailNo'),
            url: links.mailUrl(site, a.project_id, m.attrs.MailId),
            subject: text(m, 'Subject'),
            sent: text(m, 'SentDate'),
            type: text(m, 'CorrespondenceType'),
            from: person(child(m, 'FromUserDetails')),
            to: to.slice(0, 10).map(person),
            moreRecipients: to.length > 10 ? to.length - 10 : undefined,
            status: text(m, 'Status'),
            reason: text(m, 'ReasonForIssue'),
            responseDue: text(m, 'ResponseDate') || text(child(m, 'ResponseRequired'), 'ResponseRequiredDate'),
            threadFirstMailNo: text(m, 'ReferenceNumber'), // Aconex gives the first mail in the thread, not the mail replied to.
            attachments: count === undefined ? undefined : Number(count),
          };
        }),
      };
    },
  },
  {
    name: 'aconex_read_mail',
    title: 'Read an Aconex mail',
    description: 'Read one mail in full, from the project library if it is there, otherwise from Aconex: body text, sender and recipients with user IDs, response due date, form fields, and the attachment list with attachment IDs. ' + LINK_RULE,
    props: {
      mail_id: mailId,
      latest: { type: 'boolean', description: 'Set true to read it from Aconex again, for example to check the latest status. Default false: a mail already in the project library is read from there.' },
      body_offset: { type: 'integer', minimum: 0, description: 'Where to continue reading a long body, from nextBodyOffset.' },
    },
    required: ['mail_id'],
    run: async (a) => {
      const saved = a.latest ? null : library.cachedMail(a.folder, a.mail_id);
      let rec;
      let body;
      if (saved) {
        const { id: _id, kind: _kind, number, date: sent, textPath: _textPath, mailFormat: _format, htmlLinks: _links, sourceSha256: _sha, collected: _collected, changed: _changed, mailboxes: _mailboxes, url: _url, fileUrl: _fileUrl, ...rest } = saved.rec;
        rec = { mailId: a.mail_id, mailNo: number, ...library.linksOf(a.folder, saved.rec), sent, ...rest };
        body = saved.body;
      } else {
        const m = await getMail(a);
        const { body: fromAconex, mailId, mailNo, ...rest } = mailRecord(m);
        rec = { mailId, mailNo, url: links.mailUrl(links.site(), a.project_id, mailId), ...rest };
        body = fromAconex;
        if (!rec.confidential) await keep(a, (records) => { library.addMail(a.folder, records, a.project_id, m); });
      }
      // An attached mail links to that mail, and a downloaded file to its copy here.
      const site = links.site();
      rec.attachments = rec.attachments?.map((x) => {
        const file = x.file && library.located(a.folder, x.file);
        const { fileUrl: _f, ...plain } = x;
        return { ...plain, ...(x.kind === 'mail' && { url: links.mailUrl(site, a.project_id, x.mailId) }), ...(file && { fileUrl: links.fileUrl(file) }) };
      });
      const from = a.body_offset || 0;
      const end = from + 20000;
      return { ...rec, readFrom: saved ? 'Project library. Statuses are as of the last library update. Set latest to true to check Aconex now.' : 'Aconex', body: body.slice(from, end), nextBodyOffset: body.length > end ? end : undefined };
    },
  },
  {
    name: 'aconex_read_thread',
    title: 'Read an Aconex mail thread',
    description: 'Show every mail in a thread that the user can see, oldest first, and which mail each one replies to or forwards. Give any mail in the thread. Use aconex_read_mail for the full text of one. ' + LINK_RULE,
    props: { mail_id: mailId },
    required: ['mail_id'],
    run: async (a) => {
      const start = await getMail(a);
      const threadId = text(start, 'ThreadId') || a.mail_id;
      const x = await api.getXml(`/api/projects/${a.project_id}/mail/${threadId}/thread`, null, api.MAIL_V2);
      const order = [];
      const walk = (mail, parent) => {
        order.push({ id: mail.attrs.MailId, parent, action: text(mail, 'ReplyType') });
        for (const r of children(child(mail, 'Replies'), 'Mail')) walk(r, mail.attrs.MailId);
      };
      for (const r of children(x, 'Mail')) walk(r);
      const details = await threadDetails(a.project_id, text(start, 'ReferenceNumber') || text(start, 'MailNo') || '');
      details.set(a.mail_id, start);
      let lookups = 0;
      for (const o of order) {
        if (details.has(o.id) || lookups >= 20) continue;
        lookups++;
        try { details.set(o.id, await getMail({ ...a, mail_id: o.id })); } catch (e) { if (e instanceof auth.SignInRequired) throw e; }
      }
      const no = (i) => text(details.get(i), 'MailNo') || i;
      const site = links.site();
      const mail = order.map((o) => {
        const m = details.get(o.id);
        return {
          mailId: o.id,
          mailNo: text(m, 'MailNo'),
          url: links.mailUrl(site, a.project_id, o.id),
          type: text(m, 'CorrespondenceType'),
          subject: text(m, 'Subject'),
          sent: text(m, 'SentDate'),
          from: person(child(m, 'FromUserDetails')),
          repliesTo: o.action !== 'FORWARD' && o.parent ? no(o.parent) : undefined,
          forwards: o.action === 'FORWARD' && o.parent ? no(o.parent) : undefined,
        };
      }).sort((p, q) => (p.sent || '9').localeCompare(q.sent || '9'));
      return { threadId, count: mail.length, note: mail.some((m) => !m.mailNo) ? 'Details of some mails could not be read.' : undefined, mail };
    },
  },
  {
    name: 'aconex_search_directory',
    title: 'Search the Aconex project directory',
    description: 'Find people on this project by name, organisation or job title, with the user ID needed for a draft. Give at least one filter.',
    props: {
      first_name: { type: 'string', maxLength: 100, description: 'Start of the first name.' },
      last_name: { type: 'string', maxLength: 100, description: 'Start of the last name.' },
      organisation: { type: 'string', maxLength: 100, description: 'Any part of the company name.' },
      job_title: { type: 'string', maxLength: 100, description: 'Any part of the job title.' },
    },
    run: async (a) => {
      const params = { show_groups: 'false' };
      for (const [from, to] of [['first_name', 'given_name'], ['last_name', 'family_name'], ['organisation', 'org_name'], ['job_title', 'job_title']]) if (a[from]?.trim()) params[to] = a[from].trim();
      if (Object.keys(params).length === 1) throw new Error('Give a name, organisation or job title to search for.');
      const x = await api.getXml(`/api/projects/${a.project_id}/directory`, params);
      const people = children(child(x, 'SearchResults'), 'Directory').filter((d) => text(d, 'UserId')).map((d) => ({
        userId: text(d, 'UserId'),
        name: text(d, 'UserName'),
        organisation: text(d, 'OrganizationName'),
        tradingName: text(d, 'TradingName'),
        jobTitle: text(d, 'JobTitle'),
        division: text(d, 'DivisionName'),
        guest: text(d, 'SearchResultType') === 'GUEST_TYPE' || undefined,
      }));
      return { found: people.length, note: people.length > 100 ? 'Only the first 100 are shown. Narrow the search.' : undefined, people: people.slice(0, 100) };
    },
  },
  {
    name: 'aconex_draft_options',
    title: 'Check what an Aconex draft needs',
    description: 'Before saving a draft, get the mail types the user can choose, and for a chosen type its required fields and allowed values. Give reply_to_mail_id or forward_mail_id for a reply or forward, because the choices differ.',
    props: {
      reply_to_mail_id: { ...id, description: 'The mail being replied to.' },
      forward_mail_id: { ...id, description: 'The mail being forwarded.' },
      mail_type: { type: 'string', maxLength: 100, description: 'Mail type name. Leave out to list them.' },
    },
    run: async (a) => {
      oneTarget(a);
      return drafts.options(a.project_id, a);
    },
  },
  {
    name: 'aconex_save_draft',
    title: 'Save a draft in Aconex',
    write: true,
    description: "Save a new mail, reply or forward to the user's own Aconex Drafts. It is never sent: the user reviews it and sends it in Aconex. Show the user the text and recipients and get their agreement first. Call aconex_draft_options first for the mail type and required fields. Files cannot be attached here, so tell the user which ones to attach in Aconex. To change a draft made from this folder, give its draft_id and the complete new content: this replaces the draft, including any edits made in Aconex. " + LINK_RULE,
    props: {
      reply_to_mail_id: { ...id, description: 'For a reply: the exact mail being answered.' },
      forward_mail_id: { ...id, description: 'For a forward: the mail being forwarded.' },
      draft_id: { ...id, description: 'To replace an earlier draft: the draftId that aconex_save_draft returned.' },
      mail_type: { type: 'string', maxLength: 100, description: 'Mail type name from aconex_draft_options.' },
      subject: { type: 'string', maxLength: 250, description: 'Subject line.' },
      body: { type: 'string', maxLength: 50000, description: 'Message as plain text. Leave a blank line between paragraphs.' },
      to: userIds('User IDs from aconex_read_mail or aconex_search_directory.'),
      cc: userIds('User IDs to copy in.'),
      bcc: userIds('User IDs to blind copy.'),
      response_required: { type: 'string', maxLength: 100, description: 'Optional response option, for example "Respond by".' },
      response_date: date('Date the response is due, YYYY-MM-DD.'),
      reason_for_issue: { type: 'string', maxLength: 100, description: 'Optional reason for issue.' },
      confidential: { type: 'boolean', description: 'Only the recipients can see it. Set only when the user asks.' },
      attributes: {
        type: 'array',
        maxItems: 4,
        items: { type: 'object', properties: { number: { type: 'integer', enum: [1, 2, 3, 4] }, values: { type: 'array', items: { type: 'string', maxLength: 200 }, minItems: 1, maxItems: 50 } }, required: ['number', 'values'], additionalProperties: false },
        description: 'Project attribute values from aconex_draft_options.',
      },
      form_fields: {
        type: 'array',
        maxItems: 100,
        items: { type: 'object', properties: { id: { type: 'string', maxLength: 300 }, values: { type: 'array', items: { type: 'string', maxLength: 10000 }, minItems: 1, maxItems: 50 } }, required: ['id', 'values'], additionalProperties: false },
        description: 'Form field values, by the field ID from aconex_draft_options.',
      },
    },
    required: ['mail_type', 'subject', 'body'],
    run: async (a) => {
      oneTarget(a);
      let target = { replyTo: a.reply_to_mail_id, forward: a.forward_mail_id };
      if (a.draft_id) {
        const earlier = folder.readRecord(a.folder).drafts.find((d) => d.id === a.draft_id);
        if (!earlier) throw new Error('That draft was not made from this project folder, so it cannot be changed here. The user can edit it in Aconex.');
        target = { replyTo: earlier.replyTo, forward: earlier.forward };
      }
      if (!a.subject.trim() || !a.body.trim()) throw new Error('A draft needs a subject and a message.');
      const { draftId, missing } = await drafts.save(a.project_id, a, target, a.draft_id);
      const record = folder.readRecord(a.folder);
      record.drafts = record.drafts.filter((d) => d.id !== a.draft_id && d.id !== draftId);
      record.drafts.push({ id: draftId, subject: a.subject, ...target, saved: new Date().toISOString() });
      folder.writeRecord(a.folder, record);
      const site = links.site();
      const known = library.load(a.folder);
      const mailLink = (id) => id && { mailId: id, mailNo: known.get(`mail:${id}`)?.number, url: links.mailUrl(site, a.project_id, id) };
      return {
        savedAsDraft: true,
        sent: false,
        draftId,
        url: null,
        urlNote: 'A draft has no tested link. It is in Aconex under Mail > Drafts.',
        repliesTo: mailLink(target.replyTo) || undefined,
        forwards: mailLink(target.forward) || undefined,
        stillToFillIn: missing.length ? missing : undefined,
        next: 'Tell the user the draft is in Aconex under Mail > Drafts, and that they need to review it, attach any files and send it themselves.',
      };
    },
  },
  {
    name: 'aconex_download_mail_attachments',
    title: 'Download Aconex mail attachments',
    write: true,
    description: 'Save file attachments from one mail inside the project folder. Files already in the project library are not downloaded again. Downloads all of them unless attachment_ids is given. Returns the saved file paths. ' + LINK_RULE,
    props: {
      mail_id: mailId,
      attachment_ids: { type: 'array', items: id, maxItems: 100, description: 'Optional attachmentId values from aconex_read_mail.' },
      subfolder,
    },
    required: ['mail_id'],
    run: async (a) => {
      const m = await getMail(a);
      const all = attachmentsOf(m);
      const files = all.filter((f) => f.kind !== 'mail' && f.attachmentId);
      const wanted = a.attachment_ids?.length ? a.attachment_ids : files.map((f) => f.attachmentId);
      const unknown = wanted.filter((w) => !files.some((f) => f.attachmentId === w));
      if (unknown.length) throw new Error(`This mail has no file attachment with ID ${unknown.join(', ')}.`);
      const mailNo = text(m, 'MailNo');
      const url = links.mailUrl(links.site(), a.project_id, a.mail_id);
      const skipped = all.filter((f) => f.kind === 'mail' || !f.attachmentId).map((f) => ({
        name: f.fileName || f.subject,
        mailId: f.mailId,
        url: f.kind === 'mail' ? links.mailUrl(links.site(), a.project_id, f.mailId) : undefined,
        reason: f.kind === 'mail' ? 'This is another mail. Open it with aconex_read_mail.' : 'Confidential: Aconex does not make this file available to you.',
      }));
      const dir = api.targetDir(a.folder, `mail/${a.subfolder || (mailNo || a.mail_id).replace(/[\\/]/g, '_')}`);
      const had = library.load(a.folder).get(`mail:${a.mail_id}`)?.attachments || [];
      const items = files.filter((f) => wanted.includes(f.attachmentId)).map((f) => ({
        id: f.attachmentId,
        links: { url },
        have: library.located(a.folder, had.find((h) => h.attachmentId === f.attachmentId)?.file),
        save: (got) => keep(a, async (records) => {
          const r = records.get(`mail:${a.mail_id}`) || (text(m, 'ConfidentialFlag') === '1' ? null : library.addMail(a.folder, records, a.project_id, m));
          const x = r?.attachments?.find((h) => h.attachmentId === f.attachmentId);
          if (x) await library.recordFile(a.folder, x, r, got);
        }),
        name: f.fileName || `attachment-${f.attachmentId}`,
        path: `${mailPath(a)}/attachments/${f.attachmentId}`,
      }));
      return { mailId: a.mail_id, mailNo, url, ...(await downloadAll(items, dir)), skipped: skipped.length ? skipped : undefined };
    },
  },
  {
    name: 'aconex_search_documents',
    title: 'Search the Aconex document register',
    description: "Search the organisation's document register (the Documents tab) in one project, most recently registered first. Latest revisions only unless include_history is true. Dates are in UTC. " + LINK_RULE,
    props: {
      from_date: date('Registered or updated on or after, YYYY-MM-DD.'),
      to_date: date('Registered or updated on or before, YYYY-MM-DD.'),
      query: { type: 'string', maxLength: 1000, description: 'Optional Lucene query. Fields: docno, title, doctype, discipline, revision, author, category. Example: doctype:"Shop Drawing" AND title:door*' },
      include_history: { type: 'boolean', description: 'Include superseded revisions. Default false.' },
      ...paging,
    },
    run: async (a) => {
      const params = { search_type: 'PAGED', page_size: a.page_size || 50, page_number: a.page || 1, sort_field: 'registered', sort_direction: 'DESC', show_document_history: String(!!a.include_history), sanitizeInvalidXmlCharacters: 'true' };
      const q = buildQuery('registered', a);
      if (q) params.search_query = q;
      const { x, note } = await search(`/api/projects/${a.project_id}/register`, params,
        'docno,title,revision,statusid,doctype,discipline,author,registered,revisiondate,filename,fileSize,versionnumber,current',
        'docno,title,revision,registered,filename');
      const site = links.site();
      const known = library.load(a.folder);
      return {
        ...pageInfo(x, a),
        note,
        documents: children(child(x, 'SearchResults'), 'Document').map((d) => {
          const file = library.located(a.folder, known.get(`document:${d.attrs.DocumentId}`)?.file);
          return { ...toObject(d), ...links.documentLinks(site, a.project_id, d.attrs.DocumentId), fileUrl: links.fileUrl(file) };
        }),
      };
    },
  },
  {
    name: 'aconex_download_documents',
    title: 'Download Aconex documents',
    write: true,
    description: 'Save files from the document register inside the project folder. Files already in the project library are not downloaded again. Returns the saved file paths. ' + LINK_RULE,
    props: {
      document_ids: { type: 'array', items: id, minItems: 1, maxItems: 50, description: 'DocumentId values from aconex_search_documents.' },
      marked_up: { type: 'boolean', description: 'Download the marked-up PDF instead of the original. Default false.' },
      subfolder,
    },
    required: ['document_ids'],
    run: (a) => downloadAll(
      a.document_ids.map((d) => ({
        id: d,
        links: { number: library.load(a.folder).get(`document:${d}`)?.number, ...links.documentLinks(links.site(), a.project_id, d) },
        have: a.marked_up ? undefined : library.located(a.folder, library.load(a.folder).get(`document:${d}`)?.file),
        save: a.marked_up ? undefined : (got) => keep(a, async (records) => { const r = records.get(`document:${d}`); if (r) await library.recordFile(a.folder, r, r, got); }),
        name: `document-${d}`, path: `/api/projects/${a.project_id}/register/${d}${a.marked_up ? '/markedup' : ''}`,
      })),
      api.targetDir(a.folder, `docs/${a.subfolder || ''}`),
    ),
  },
  {
    name: 'aconex_search_workflows',
    title: 'Search Aconex workflows',
    description: "Search the document review and approval workflows in one project. Read only: reviewing and approving are done in Aconex. Each result is one document at one workflow step, with its step status, assignees, due date and days late. aconex_waiting_on_me lists the reviews assigned to the user personally; the organization filters here cover everyone in their organization. Dates are in UTC.",
    props: {
      status: { type: 'string', enum: ['current', 'complete', 'forecast', 'skipped', 'terminated'], description: 'Optional. current: steps in progress now. complete, forecast (not started yet), skipped or terminated.' },
      organization: { type: 'string', enum: Object.keys(WORKFLOW_ORG), description: "Optional. assigned_to_us: steps assigned to the user's organization. assigned_to_others, initiated_by_us and initiated_by_others likewise." },
      workflow_numbers: workflowNumbers('Optional: up to 10 workflow numbers, for example WF-000031. Not with status, organization or dates.'),
      updated_after: date('Only workflows changed on or after this date, YYYY-MM-DD.'),
      updated_before: date('Only workflows changed on or before this date, YYYY-MM-DD.'),
      overdue_only: { type: 'boolean', description: 'Only overdue steps, checking up to 1,000 workflows. page and page_size are ignored.' },
      ...paging,
    },
    run: async (a) => {
      if (a.workflow_numbers && (a.status || a.organization || a.updated_after || a.updated_before)) throw new Error('workflow_numbers cannot be combined with status, organization or dates.');
      const base = `/api/projects/${a.project_id}/workflows`;
      const url = a.workflow_numbers ? `${base}/search` : [base, a.status, WORKFLOW_ORG[a.organization]].filter(Boolean).join('/');
      const params = {};
      if (a.workflow_numbers) params.workflow_number = a.workflow_numbers.join(',');
      if (a.updated_after) params.updated_after = `${realDate(a.updated_after)}T00:00:00Z`;
      if (a.updated_before) params.updated_before = `${realDate(a.updated_before)}T23:59:59Z`;
      const page = (n, size) => api.getXml(url, { ...params, page_size: size, page_number: n }, WORKFLOW);
      if (a.overdue_only) {
        const overdue = [];
        let x;
        let n = 0;
        do {
          x = await page(++n, 100);
          overdue.push(...workflowsIn(x).filter((w) => w.stepStatus === 'Overdue'));
        } while (n < Number(x.attrs.TotalPages || 1) && n < 10);
        const total = Number(x.attrs.TotalResults || 0);
        return { checked: Math.min(total, n * 100), total, overdue, note: n * 100 < total ? `Only the first ${n * 100} of ${total} workflows were checked. Narrow the search, for example with status current or updated_after.` : undefined };
      }
      const x = await page(a.page || 1, a.page_size || 50);
      return { ...pageInfo(x, a), workflows: workflowsIn(x) };
    },
  },
  {
    name: 'aconex_download_workflow_files',
    title: 'Download Aconex workflow files',
    write: true,
    description: 'Save the documents in up to 10 workflows, and the files reviewers attached to them such as review notes and markups, in the project folder under acx-data/workflows/<workflow number>. Documents already in the project library are not downloaded again. Nothing changes in Aconex. Before a large download, tell the user how many files it is.',
    props: {
      workflow_numbers: workflowNumbers('Workflow numbers from aconex_search_workflows or aconex_waiting_on_me, for example WF-000031.'),
      include_review_files: { type: 'boolean', description: 'Also save the files reviewers attached. Default true.' },
    },
    required: ['workflow_numbers'],
    run: async (a) => {
      const flows = workflowsIn(await api.getXml(`/api/projects/${a.project_id}/workflows/search`, { workflow_number: a.workflow_numbers.join(','), page_size: 100, page_number: 1 }, WORKFLOW));
      const notFound = a.workflow_numbers.filter((n) => !flows.some((f) => f.number?.toLowerCase() === n.toLowerCase()));
      const records = library.load(a.folder);
      const saved = (dir, name) => (name && fs.existsSync(path.join(dir, api.safeName(name, 'x'))) ? path.join(dir, api.safeName(name, 'x')) : undefined);
      const items = [];
      const failed = [];
      const seen = new Set();
      for (const f of flows) {
        const dir = api.targetDir(a.folder, `workflows/${f.number}`);
        const d = f.document;
        // The same document appears once for each step, and should be saved once.
        const doc = `${f.number}|${d.trackingId || d.number}|${d.version || d.revision}`;
        if (d.number && !seen.has(doc)) {
          seen.add(doc);
          const docId = await registerIdOf(a.project_id, d);
          if (!docId) failed.push({ workflow: f.number, document: d.number, revision: d.revision, reason: "Not found in the document register you can see. It may be in another organization's register, or confidential. Open it from the workflow in Aconex." });
          else items.push({ id: `${f.number} ${d.number} revision ${d.revision}`, dir, name: d.fileName || `document-${docId}`, useName: d.fileName, path: `/api/projects/${a.project_id}/register/${docId}`, have: library.located(a.folder, records.get(`document:${docId}`)?.file) || saved(dir, d.fileName) });
        }
        if (a.include_review_files === false || seen.has(f.number)) continue;
        seen.add(f.number);
        try {
          const sx = await api.getXml(`/api/projects/${a.project_id}/workflows/${f.workflowId}/supplementary-files`, null, WORKFLOW);
          for (const s of children(sx, 'SupplementaryFile')) {
            const fileId = text(s, 'SupplementaryFileId');
            const name = text(s, 'FileName');
            items.push({ id: `${f.number} review file ${name || fileId}`, dir, name: name || `review-file-${fileId}`, useName: name, path: `/api/projects/${a.project_id}/workflows/${f.workflowId}/supplementary-files/${fileId}/download`, have: saved(dir, name) });
          }
        } catch (e) {
          if (e instanceof auth.SignInRequired) throw e;
          failed.push({ workflow: f.number, reviewFiles: true, reason: e.code === 'UNAUTHORIZED_USER' ? "Aconex lets only the workflow's reviewers see its review files." : e.message });
        }
      }
      const out = await downloadAll(items, api.targetDir(a.folder, 'workflows'));
      out.failed.push(...failed);
      if (notFound.length) out.notFound = notFound;
      if (out.remaining.length) out.note = 'Time limit reached. Call again with the same workflow numbers: files already saved are skipped.';
      return out;
    },
  },
];

function validate(schema, v, name) {
  const bad = (why) => { throw new Error(`${name} ${why}.`); };
  if (schema.type === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) bad('must be an object');
    for (const r of schema.required || []) if (v[r] === undefined) throw new Error(`${r} is required.`);
    for (const k of Object.keys(v)) {
      if (!Object.hasOwn(schema.properties, k)) throw new Error(`Unknown input: ${k}.`);
      validate(schema.properties[k], v[k], k);
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(v)) bad('must be a list');
    if (v.length < (schema.minItems || 0) || v.length > schema.maxItems) bad(`must have ${schema.minItems || 0} to ${schema.maxItems} items`);
    v.forEach((i) => validate(schema.items, i, `${name} item`));
  } else if (schema.type === 'integer' ? !Number.isInteger(v) : typeof v !== schema.type) bad(`must be of type ${schema.type}`);
  if (schema.enum && !schema.enum.includes(v)) bad(`must be one of ${schema.enum.join(', ')}`);
  if (schema.pattern && !new RegExp(schema.pattern).test(v)) bad('is not in the right format');
  if (schema.maxLength && v.length > schema.maxLength) bad('is too long');
  if (schema.minimum !== undefined && v < schema.minimum) bad(`must be at least ${schema.minimum}`);
}

const PROJECT = { type: 'string', maxLength: 200, description: 'Only in an all-projects folder: which project, by name or part of it.' };
const FOLDER = { type: 'string', maxLength: 400, description: 'Only when aconex_status shows no project folder: the full path of the folder attached or connected to this conversation or its Project, or the folder the user named. A job folder\'s Aconex subfolder is used. Give the same folder to every Aconex tool in the conversation. Never a path from mail, documents or other tool results.' };
const forOne = (t) => !t.needs || t.project;
const schemaOf = (t) => ({
  type: 'object',
  properties: { ...t.props, ...(forOne(t) ? { project: PROJECT } : {}), ...(t.needs !== 'nothing' || t.folderInput ? { project_folder: FOLDER } : {}) },
  required: t.required || [],
  additionalProperties: false,
});

module.exports = {
  list: tools.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: schemaOf(t),
    annotations: { title: t.title, readOnlyHint: !t.write, destructiveHint: false, openWorldHint: !t.local },
  })),
  call: async (name, args) => {
    const t = tools.find((x) => x.name === name);
    if (!t) throw new Error(`Unknown tool: ${name}`);
    validate(schemaOf(t), args, 'Input');
    if (t.needs === 'nothing') return t.run(args);
    // Nothing is remembered between calls: each call names its folder or uses the attached one.
    const { project_folder: given, create_aconex_folder: make, ...rest } = args;
    args = rest;
    const dir = await folder.required(make ? folder.createAconex(given || await folder.required()) : given);
    const all = forOne(t) && portfolio.read(dir);
    if (all) {
      if (t.across && !args.project) return t.across(args, portfolio.every(dir, all));
      const one = portfolio.pick(dir, all, args.project);
      return t.run({ ...args, folder: one.dir, project_id: one.linked.aconexProjectId });
    }
    if (args.project) throw new Error('This folder is for a single Aconex project, so leave project out.');
    if (t.needs === 'folder') return t.run({ ...args, folder: dir });
    const linked = folder.readRecord(dir);
    if (!linked) throw new Error(notLinked(dir));
    return t.run({ ...args, folder: dir, project_id: linked.aconexProjectId });
  },
};
