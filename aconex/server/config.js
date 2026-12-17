'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const protect = require('./protect');

const VERSION = require('../.claude-plugin/plugin.json').version;
const env = process.env;
let file = {};
let configError = '';
try {
  file = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8').replace(/^﻿/, ''));
} catch (e) {
  configError = `config.json in the Aconex plugin could not be read: ${e.message}`;
}

function baseUrl(value, fallback) {
  const u = new URL(value || fallback);
  if (u.protocol !== 'https:' && u.hostname !== '127.0.0.1') throw new Error(`Aconex addresses must use https: ${u.href}`);
  return u.href.replace(/\/+$/, '');
}

const clientType = (env.ACONEX_CLIENT_TYPE || 'installed').trim();
if (!['installed', 'user-bound'].includes(clientType)) configError ||= 'ACONEX_CLIENT_TYPE must be "installed" or "user-bound".';

const presetId = (env.ACONEX_CLIENT_ID || '').trim();
const stateDir = env.ACONEX_STATE_DIR || path.join(os.homedir(), '.aconex-connector');
const connectionFile = path.join(stateDir, 'connection.json');

// Each person enters the Client ID once, on the setup page. It is never part of the plugin itself.
// (ACONEX_CLIENT_ID is for tests.) The file is checked each time, because another Claude session
// may have just completed setup.
const NONE = { clientId: '', clientType: 'installed' };
let saved = { raw: null, client: NONE };

function client() {
  if (presetId) return { clientId: presetId, clientType };
  let raw;
  try { raw = fs.readFileSync(connectionFile, 'utf8'); } catch { return NONE; }
  if (saved.raw === raw) return saved.client;
  try {
    const old = JSON.parse(raw); // Versions before 0.8.1 kept it as plain text.
    const c = typeof old.clientId === 'string' ? old : protect.open(raw, 'client');
    if (typeof c?.clientId !== 'string') return NONE;
    saved = { raw, client: { clientId: c.clientId, clientType: c.clientType } };
    if (old.clientId) saveClient(saved.client);
  } catch { if (saved.raw !== raw) return NONE; }
  return saved.client;
}

function saveClient(c) {
  saved = { raw: protect.write(connectionFile, 'client', c), client: c };
}

module.exports = {
  preset: !!presetId,
  saveClient,
  get clientId() { return client().clientId; },
  get userBound() { return client().clientType === 'user-bound'; },
  VERSION,
  configError,
  lobbyUrl: baseUrl(env.ACONEX_LOBBY_URL || file.lobbyUrl, 'https://constructionandengineering.oraclecloud.com'),
  apiUrl: baseUrl(env.ACONEX_API_URL || file.apiUrl, 'https://api.aconex.com'),
  stateDir,
  maxFileBytes: 500 * 1024 * 1024,
};
