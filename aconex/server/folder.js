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
  + 'Ask the user where the Aconex files for this project should be stored. Suggest the existing job folder, or a new folder named after the project. Desktop, Documents and Downloads themselves are not suitable, but a folder inside them is. '
  + 'Then attach the folder they choose: use a tool that changes or requests the session folder if you have one, otherwise ask them to start a session in that folder (Code tab) or open the project with it attached (Cowork). Do not choose a place for them. '
  + 'Do not look for another way to reach Aconex.';

// Set by index.js when Claude can tell us which folders are attached.
let askClaude = async () => [];
const setRootsSource = (fn) => { askClaude = fn; };

const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
const fold = (p) => (process.platform === 'linux' ? p : p.toLowerCase());
const same = (a, b) => fold(real(a)) === fold(real(b));
function inside(dir, parent) {
  const rel = path.relative(fold(real(parent)), fold(real(dir)));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// Returns why a folder cannot be used as a project folder, or '' if it can.
function problem(dir) {
  let st;
  try { st = fs.statSync(dir); } catch { return 'it cannot be opened'; }
  if (!st.isDirectory()) return 'it is not a folder';
  const home = os.homedir();
  const { APPDATA, LOCALAPPDATA, OneDrive, OneDriveCommercial } = process.env;
  const appFolders = process.platform === 'darwin'
    ? [path.join(home, 'Library', 'Application Support'), path.join(home, 'Library', 'Caches')]
    : [APPDATA, LOCALAPPDATA].filter(Boolean);
  if (appFolders.some((p) => inside(dir, p))) return 'it is a temporary folder made by the app, not a project folder';
  const roots = [home, OneDrive, OneDriveCommercial].filter(Boolean);
  const general = [path.parse(real(dir)).root, ...roots, ...roots.flatMap((r) => ['Desktop', 'Documents', 'Downloads'].map((n) => path.join(r, n)))];
  if (general.some((p) => same(dir, p))) return 'it is a general folder, not one for a single project';
  return '';
}

async function candidates() {
  const found = [];
  try {
    for (const r of await askClaude()) if (/^file:/i.test(r?.uri || '')) found.push(fileURLToPath(r.uri));
  } catch { /* fall back to the environment */ }
  if (process.env.CLAUDE_PROJECT_DIR) found.push(process.env.CLAUDE_PROJECT_DIR);
  return [...new Set(found)].map((dir) => ({ dir, problem: problem(dir) }));
}

async function find() {
  const all = await candidates();
  const ok = all.filter((c) => !c.problem).map((c) => c.dir);
  return { dir: ok.find((d) => [RECORD, ALL_RECORD].some((f) => fs.existsSync(path.join(d, f)))) || ok[0], all };
}

async function required() {
  const { dir, all } = await find();
  if (dir) return dir;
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

module.exports = { NO_FOLDER, SAVE_IN, ALL_RECORD, inside, setRootsSource, find, required, readRecord, writeRecord };
