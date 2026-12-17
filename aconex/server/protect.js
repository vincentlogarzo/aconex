'use strict';
// Keeps saved details safe on this computer. On Windows they are encrypted to the current Windows
// user (DPAPI). Elsewhere they are a file that only the current user can read.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function dpapi(op, input) {
  const script = `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); [Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${op}($b,$null,'CurrentUser')))`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { input: input.toString('base64'), encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (r.status !== 0 || !r.stdout) throw new Error('Windows could not protect or read the saved Aconex details.');
  return Buffer.from(r.stdout.trim(), 'base64');
}

// Returns the text that was written, so callers can tell later whether the file changed.
function write(file, key, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const raw = JSON.stringify(process.platform === 'win32'
    ? { dpapi: dpapi('Protect', Buffer.from(JSON.stringify(value))).toString('base64') }
    : { [key]: value });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, raw, { mode: 0o600 });
  fs.renameSync(temp, file);
  return raw;
}

function open(raw, key) {
  const box = JSON.parse(raw);
  return box.dpapi ? JSON.parse(dpapi('Unprotect', Buffer.from(box.dpapi, 'base64')).toString('utf8')) : box[key];
}

module.exports = { write, open };
