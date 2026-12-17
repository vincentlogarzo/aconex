'use strict';
// The project folder rule: Aconex is available only inside an attached project folder,
// each folder is linked to one Aconex project, and everything is saved inside that folder.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fileURLToPath } = require('url');

const RECORD = 'aconex-project.json';
const ALL_RECORD = 'aconex-projects.json'; // A folder that covers several projects.
const SAVE_IN = 'acx-data';
const MAX_DRAFTS = 100;

const NO_FOLDER = 'The Aconex plugin works only inside a project folder, and no project folder is attached here. '
  + 'If the user attached or connected a folder to this conversation or its Project and the plugin did not receive it, or the user named the folder for this project, for example in their Project instructions, give that folder\'s full path as project_folder to every Aconex tool in this conversation. If it is a job folder, its Aconex subfolder is used. '
  + 'Otherwise ask the user where the Aconex files for this project should be stored. If their request did not clearly name the Aconex project, ask for that in the same question. Suggest an Aconex folder inside their existing job folder. Desktop, Documents and Downloads themselves are not suitable, but a folder inside them is. Do not choose a place for them. '
  + 'Do not look for another way to reach Aconex.';

// Set by index.js. Gives the folders Claude says are attached, or null if Claude cannot say.
let askClaude = async () => null;
const setRootsSource = (fn) => { askClaude = fn; };

// The real path, also for a folder not made yet: its nearest existing parent is resolved, so short Windows names still compare.
function real(p) {
  const full = path.resolve(p);
  try { return fs.realpathSync.native(full); } catch {
    const parent = path.dirname(full);
    return parent === full ? full : path.join(real(parent), path.basename(full));
  }
}
const fold = (p) => (process.platform === 'linux' ? p : p.toLowerCase());
const same = (a, b) => fold(real(a)) === fold(real(b));
function inside(dir, parent) {
  const rel = path.relative(fold(real(parent)), fold(real(dir)));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// Returns why a place can never be a project folder, or '' if it can. Needs nothing on disk.
function placeProblem(dir) {
  if (!path.isAbsolute(dir)) return 'it is not a full path';
  const home = os.homedir();
  const { APPDATA, LOCALAPPDATA, OneDrive, OneDriveCommercial, SystemRoot, ProgramFiles, ProgramData } = process.env;
  const appFolders = process.platform === 'darwin'
    ? [path.join(home, 'Library', 'Application Support'), path.join(home, 'Library', 'Caches')]
    : [APPDATA, LOCALAPPDATA].filter(Boolean);
  if (appFolders.some((p) => inside(dir, p))) return 'it is a temporary folder made by the app, not a project folder';
  if ([SystemRoot, ProgramFiles, process.env['ProgramFiles(x86)'], ProgramData].filter(Boolean).some((p) => inside(dir, p))) return 'it is a system folder, not a project folder';
  const roots = [home, OneDrive, OneDriveCommercial].filter(Boolean);
  const general = [path.parse(real(dir)).root, ...roots, ...roots.flatMap((r) => ['Desktop', 'Documents', 'Downloads'].map((n) => path.join(r, n)))];
  if (general.some((p) => same(dir, p))) return 'it is a general folder, not one for a single project';
  return '';
}

// Returns why a folder cannot be used as a project folder, or '' if it can.
function problem(dir) {
  const where = placeProblem(dir);
  if (where) return where;
  let st;
  try { st = fs.statSync(dir); } catch { return 'it cannot be opened'; }
  if (!st.isDirectory()) return 'it is not a folder';
  return '';
}

// The message for a folder the user named that cannot be used.
function refused(given, why) {
  return `${given} cannot be used as the project folder: ${why}. `
    + (why === 'it cannot be opened'
      ? 'Check the path with the user. If it is an Aconex folder that does not exist yet and they agree, call aconex_link_project with this project_folder and create_aconex_folder set to true.'
      : 'Ask the user for another folder. Do not choose one for them.');
}

// A job folder keeps its Aconex files in an Aconex subfolder.
const AQ = 'Aconex';
const linkedHere = (dir) => [RECORD, ALL_RECORD].some((f) => fs.existsSync(path.join(dir, f)));
const namedAconex = (dir) => path.basename(dir).toLowerCase() === AQ.toLowerCase();
function aconexChild(dir) {
  try {
    const e = fs.readdirSync(dir, { withFileTypes: true }).find((x) => x.isDirectory() && namedAconex(x.name));
    return e ? path.join(dir, e.name) : null;
  } catch { return null; }
}

// The folder to work in: the folder itself if it is linked, otherwise its Aconex subfolder if it has one.
function settle(dir) {
  if (linkedHere(dir)) return dir;
  const sub = aconexChild(dir);
  return sub && !problem(sub) ? sub : dir;
}

// Where an unlinked folder's Aconex files would go, if not in the folder itself.
const suggestion = (dir) => (linkedHere(dir) || namedAconex(dir) ? null : path.join(dir, AQ));

// Makes the Aconex folder for a folder the user agreed to: the folder itself if it is named Aconex,
// otherwise an Aconex subfolder inside it. Only that last folder is created.
function createAconex(base) {
  const why = placeProblem(base);
  if (why) throw new Error(refused(base, why));
  const full = path.resolve(base);
  if (fs.existsSync(full) && linkedHere(full)) return full;
  const target = namedAconex(full) ? full : (aconexChild(full) || path.join(full, AQ));
  if (fs.existsSync(target)) return target;
  const parent = path.dirname(target);
  let st;
  try { st = fs.statSync(parent); } catch { /* reported below */ }
  if (!st?.isDirectory()) throw new Error(`${target} was not created, because ${parent} does not exist. Check the path with the user.`);
  fs.mkdirSync(target);
  return target;
}

async function candidates() {
  const found = [];
  const checked = [];
  let roots = null;
  try { roots = await askClaude(); } catch { /* treated as not available */ }
  checked.push(roots === null
    ? 'This Claude session does not tell plugins which folders are attached.'
    : `This Claude session reported ${roots.length} attached folder${roots.length === 1 ? '' : 's'}.`);
  for (const r of roots || []) if (/^file:/i.test(r?.uri || '')) found.push(fileURLToPath(r.uri));
  if (process.env.CLAUDE_PROJECT_DIR) found.push(process.env.CLAUDE_PROJECT_DIR);
  else checked.push('No Code tab session folder is set.');
  return { all: [...new Set(found)].map((dir) => ({ dir, problem: problem(dir) })), checked };
}

// given: a folder the user named, passed as project_folder. It comes before attached folders.
async function find(given) {
  if (given) {
    const why = problem(given);
    return { dir: why ? undefined : settle(path.resolve(given)), all: [{ dir: given, problem: why }], checked: [] };
  }
  const { all, checked } = await candidates();
  const ok = all.filter((c) => !c.problem).map((c) => settle(c.dir));
  return { dir: ok.find(linkedHere) || ok[0], all, checked };
}

async function required(given) {
  const { dir, all } = await find(given);
  if (dir) return dir;
  if (given) throw new Error(refused(given, all[0].problem));
  throw new Error(NO_FOLDER + all.map((c) => ` (${c.dir} was not used: ${c.problem}.)`).join(''));
}

function readRecord(dir) {
  const file = path.join(dir, RECORD);
  if (!fs.existsSync(file)) return null;
  let r;
  try { r = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { /* reported below */ }
  if (!r || !/^[0-9A-Za-z_-]+$/.test(r.aconexProjectId || '')) {
    throw new Error(`${RECORD} in the project folder is damaged. Ask the user which Aconex project this folder is for, then link it again with aconex_link_project and replace set to true.`);
  }
  return { ...r, drafts: Array.isArray(r.drafts) ? r.drafts : [] };
}

function writeRecord(dir, record) {
  const file = path.join(dir, RECORD);
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify({ ...record, drafts: (record.drafts || []).slice(-MAX_DRAFTS) }, null, 2)}\n`);
  fs.renameSync(temp, file);
}

module.exports = { NO_FOLDER, SAVE_IN, ALL_RECORD, inside, setRootsSource, find, required, refused, createAconex, suggestion, readRecord, writeRecord };
