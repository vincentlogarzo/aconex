'use strict';
// Fails if a file that Git tracks, or would add, looks like it holds an Aconex Client ID, a secret or project data.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
const CONTENT = [
  [/SCP_\w+_APPID/i, 'an Aconex Client ID'],
  [/idcscs-[0-9a-f]{8}-[0-9a-f-]{20,}/i, 'an Aconex client secret'],
  [/"(clientId|clientSecret|client_secret|refreshToken)"\s*:\s*"[^"]{12,}"/i, 'a saved Client ID, secret or sign-in'],
  [/\beyJ[\w-]{20,}\.[\w-]{20,}\./, 'a sign-in token'],
];
const NAMES = /(^|\/)(acx-data|rfi-tracking|updates|\.aconex-connector)\/|(^|\/)(aconex-projects?\.json|connection\.json|session\.json|catalogue\.jsonl)$|\.(xlsx|xls|csv|zip|pdf)$/i;

const problems = [];
for (const f of files) {
  const full = path.join(root, f);
  if (!fs.existsSync(full)) continue;
  if (NAMES.test(f)) problems.push(`${f}: project data or saved details do not belong in this repository.`);
  const body = fs.readFileSync(full, 'utf8');
  for (const [pattern, what] of CONTENT) if (pattern.test(body)) problems.push(`${f}: looks like it holds ${what}.`); // The value itself is never printed.
}
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(`Checked ${files.length} files: no Client ID, secret or project data found`);
