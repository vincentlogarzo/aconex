'use strict';
// Two kinds of Aconex OAuth client:
// - "Installed Application": authorization code + PKCE, no client secret. Each person signs in as themselves.
// - "User-Bound Integration": client credentials with a secret. Always acts as the one bound user.
//   The user types the secret into a page served by this process on their own computer.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const cfg = require('./config');
const protect = require('./protect');

const DAY = 86400e3;
const REFRESH_LIFE = 7 * DAY; // Documented Aconex refresh token lifetime.
const tokenFile = path.join(cfg.stateDir, 'session.json');
const lockFile = path.join(cfg.stateDir, 'refresh.lock');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class SignInRequired extends Error {}

let cache = null; // { raw, session }
function load() {
  let raw;
  try { raw = fs.readFileSync(tokenFile, 'utf8'); } catch { cache = null; return null; }
  if (cache && cache.raw === raw) return cache.session;
  try {
    const session = protect.open(raw, 'session');
    // A session belongs to one client and one Lobby.
    if (!session || session.clientId !== cfg.clientId || session.lobbyUrl !== cfg.lobbyUrl || !!session.clientSecret !== cfg.userBound) return null;
    cache = { raw, session };
    return session;
  } catch { return null; }
}

function save(session) {
  const raw = protect.write(tokenFile, 'session', session);
  cache = { raw, session };
}

function clear() {
  cache = null;
  fs.rmSync(tokenFile, { force: true });
}

function requireClientId() {
  if (cfg.configError) throw new Error(cfg.configError);
  if (!cfg.clientId) throw new SignInRequired('Aconex has not been connected on this computer yet.');
}

function claims(accessToken) {
  try { return JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString('utf8')); } catch { return {}; }
}

async function tokenRequest(clientId, params, secret) {
  const res = await fetch(`${cfg.lobbyUrl}/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', ...(secret && { Authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}` }) },
    body: new URLSearchParams(secret ? params : { client_id: clientId, ...params }),
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  let body = {};
  try { body = await res.json(); } catch { /* handled below */ }
  if (!res.ok || !body.access_token) {
    const e = new Error(`Aconex sign-in service returned ${res.status}: ${body.error || 'unexpected response'}${body.error_description ? ` (${body.error_description})` : ''}`);
    e.code = body.error;
    throw e;
  }
  const c = claims(body.access_token);
  const now = Date.now();
  return {
    clientId,
    lobbyUrl: cfg.lobbyUrl,
    accessToken: body.access_token,
    accessExpires: now + (Number(body.expires_in) || 3600) * 1000,
    refreshToken: body.refresh_token || params.refresh_token,
    refreshIssued: now,
    user: c.user_hat || c.sub || '',
    site: c.user_site || '',
  };
}

async function userBoundSession({ clientId, clientSecret, userId, userSite }) {
  const s = await tokenRequest(clientId, { grant_type: 'client_credentials', ...(userId && { user_id: userId, user_site: userSite }) }, clientSecret);
  return { ...s, refreshToken: undefined, clientSecret, userId, userSite };
}

// Several Claude sessions may run this server at once and refresh tokens rotate,
// so only one process refreshes at a time and the others pick up its result.
async function withLock(fn) {
  fs.mkdirSync(cfg.stateDir, { recursive: true, mode: 0o700 });
  const deadline = Date.now() + 60000;
  for (;;) {
    try { fs.closeSync(fs.openSync(lockFile, 'wx')); break; } catch (e) {
      if (!['EEXIST', 'EPERM', 'EBUSY'].includes(e.code) || Date.now() > deadline) throw e;
      try { if (Date.now() - fs.statSync(lockFile).mtimeMs > 50000) fs.rmSync(lockFile, { force: true }); } catch { /* released */ }
      await sleep(200);
    }
  }
  try { return await fn(); } finally { fs.rmSync(lockFile, { force: true }); }
}

let refreshing = null;
function refresh(previousAccessToken) {
  refreshing ??= withLock(async () => {
    const s = load();
    if (!s) throw new SignInRequired('Not signed in to Aconex.');
    if (s.accessToken !== previousAccessToken && s.accessExpires - Date.now() > 60000) return s;
    try {
      const next = cfg.userBound ? await userBoundSession(s) : await tokenRequest(s.clientId, { grant_type: 'refresh_token', refresh_token: s.refreshToken });
      save(next);
      return next;
    } catch (e) {
      if (cfg.userBound && ['invalid_client', 'unauthorized_client'].includes(e.code)) {
        throw new SignInRequired(`Aconex rejected the saved client secret. It may have been replaced, or the client disabled. ${e.message}`);
      }
      if (!cfg.userBound && e.code === 'invalid_grant') {
        clear();
        throw new SignInRequired('The Aconex sign-in has expired. Aconex sign-ins last 7 days unless renewed.');
      }
      throw e;
    }
  }).finally(() => { refreshing = null; });
  return refreshing;
}

async function accessToken(rejected) {
  requireClientId();
  const s = load();
  if (!s) throw new SignInRequired('Not signed in to Aconex.');
  if (s.accessToken !== rejected && s.accessExpires - Date.now() > 60000) return s.accessToken;
  return (await refresh(s.accessToken)).accessToken;
}

// Renew a sign-in that is over a day old, so it does not lapse between weekly runs.
async function keepAlive() {
  try {
    const s = cfg.clientId && !cfg.userBound && load();
    if (s && Date.now() - s.refreshIssued > DAY) await refresh(s.accessToken);
  } catch (e) { process.stderr.write(`Aconex keep-alive: ${e.message}\n`); }
}

function openBrowser(url) {
  if (process.env.ACONEX_NO_BROWSER) return;
  const [cmd, args] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const p = spawn(cmd, args, { detached: true, stdio: 'ignore' });
  p.on('error', () => {});
  p.unref();
}

let pending = null; // { url, done, cancel }

// Remember the connection only once Aconex has accepted it, so a typing mistake is never saved.
function complete(session, clientType) {
  return withLock(async () => {
    if (!cfg.preset) cfg.saveClient({ clientId: session.clientId, clientType });
    save(session);
  });
}

async function listen() {
  const server = http.createServer();
  await new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function sendPage(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    Connection: 'close',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  });
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Connect Aconex</title><style>
:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem}
label{display:block;margin:1rem 0 .3rem}input:not([type=radio]){width:100%;box-sizing:border-box;padding:.5rem;font:inherit}
fieldset{margin:1.2rem 0 0;padding:.4rem 1rem 1rem}fieldset label{margin:.6rem 0 0}button,.button{display:inline-block;margin-top:1.2rem;padding:.6rem 1.2rem;font:inherit}
.err{border-left:4px solid #c0392b;padding-left:.8rem}summary{margin-top:1rem;cursor:pointer}
#secret{display:none}form:has([value=user-bound]:checked) #secret,form.bound #secret{display:block}</style>${html}`);
}

function setupForm(route, v, error) {
  const bound = v.clientType === 'user-bound';
  return `<h1>Connect Aconex</h1>${error ? `<p class="err" role="alert">${escapeHtml(error)}</p>` : ''}
<p>These details come from Aconex Lobby, under OAuth Clients. They are used only to connect to Aconex and are saved on this computer.</p>
<form method="post" action="${route}"${cfg.preset && bound ? ' class="bound"' : ''}>
<label for="c">Client ID</label><input id="c" name="client_id" value="${escapeHtml(v.clientId)}" autocomplete="off" spellcheck="false" required${cfg.preset ? ' readonly' : ' autofocus'}>
${cfg.preset ? '' : `<fieldset><legend>Type shown in Lobby</legend>
<label><input type="radio" name="client_type" value="installed"${bound ? '' : ' checked'}> Installed Application: you sign in with your own Aconex login</label>
<label><input type="radio" name="client_type" value="user-bound"${bound ? ' checked' : ''}> User-Bound Integration: uses a client secret</label></fieldset>`}
<div id="secret"><label for="s">Client secret (Claude does not see this)</label><input id="s" name="secret" type="password" autocomplete="off">
<details><summary>More than one Aconex account on this login?</summary><label for="u">Aconex user ID</label><input id="u" name="user_id" autocomplete="off"><label for="a">Aconex address, for example https://au1.aconex.com</label><input id="a" name="user_site" autocomplete="off"></details></div>
<button>Continue</button></form>`;
}

async function startSetup() {
  const { server, origin } = await listen();
  const route = `/${crypto.randomBytes(24).toString('base64url')}`; // Unguessable, so other web pages cannot post here.
  let finish;
  const done = new Promise((resolve) => {
    const timer = setTimeout(() => finish({ error: 'The connection details were not entered within 10 minutes.' }), 600000);
    finish = (result) => {
      clearTimeout(timer);
      server.close();
      pending = null;
      resolve(result);
    };
  });
  let busy = false;
  server.on('request', async (req, res) => {
    if (req.url !== route || req.headers.host !== origin.slice(7)) return sendPage(res, 404, '<p>Not found.</p>');
    const v = { clientId: cfg.clientId, clientType: cfg.userBound ? 'user-bound' : 'installed' };
    if (req.method === 'GET') return sendPage(res, 200, setupForm(route, v));
    if (req.method !== 'POST' || busy) return sendPage(res, 400, '<p>Please wait, then reload this page.</p>');
    busy = true;
    try {
      let raw = '';
      for await (const c of req) { raw += c; if (raw.length > 10000) throw new Error('Too much was entered.'); }
      const form = new URLSearchParams(raw);
      const field = (n) => (form.get(n) || '').trim();
      if (!cfg.preset) {
        v.clientId = field('client_id');
        v.clientType = field('client_type') === 'user-bound' ? 'user-bound' : 'installed';
      }
      if (!v.clientId) throw new Error('Enter the Client ID.');
      if (/^idcscs-/i.test(v.clientId)) { v.clientId = ''; throw new Error('That is a client secret, not a Client ID. The Client ID is the other value on the Lobby page.'); }
      if (v.clientType === 'installed') {
        // Hand over to the normal Aconex sign-in page.
        const next = await startBrowserSignIn(v.clientId);
        finish(next.done);
        pending = next;
        return sendPage(res, 200, `<meta http-equiv="refresh" content="0;url=${escapeHtml(next.url)}"><h1>Opening Aconex</h1><p><a class="button" href="${escapeHtml(next.url)}">Continue to the Aconex sign-in page</a></p>`);
      }
      const entry = { clientId: v.clientId, clientSecret: field('secret'), userId: field('user_id') || undefined, userSite: field('user_site').replace(/\/+$/, '') || undefined };
      if (!entry.clientSecret) throw new Error('Enter the client secret.');
      if (!entry.userId !== !entry.userSite) throw new Error('Enter both the user ID and the Aconex address, or neither.');
      const s = await userBoundSession(entry);
      await complete(s, 'user-bound');
      sendPage(res, 200, '<h1>Connected</h1><p>You can close this tab and return to Claude.</p>');
      finish({ session: s });
    } catch (e) {
      busy = false;
      sendPage(res, 400, setupForm(route, v, e.message === 'fetch failed' ? 'Could not reach Aconex. Check the internet connection.' : e.message));
    }
  });
  return { url: origin + route, done, cancel: () => finish({ error: 'This sign-in was replaced by a newer one.' }) };
}

async function startBrowserSignIn(clientId) {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const state = crypto.randomBytes(24).toString('base64url');
  const { server, origin } = await listen();
  const redirect = `${origin}/oauth2/callback`;
  const url = `${cfg.lobbyUrl}/auth/authorize?${new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirect,
    state,
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  })}`;
  let finish;
  const done = new Promise((resolve) => {
    const timer = setTimeout(() => finish({ error: 'Sign-in was not completed within 10 minutes.' }), 600000);
    finish = (result) => {
      clearTimeout(timer);
      server.close();
      pending = null;
      resolve(result);
    };
  });
  let used = false;
  server.on('request', async (req, res) => {
    const page = (status, msg) => sendPage(res, status, `<p>${msg}</p>`);
    let u;
    try { u = new URL(req.url, redirect); } catch { return page(400, 'Not valid.'); }
    if (req.method !== 'GET' || u.pathname !== '/oauth2/callback') return page(404, 'Not found.');
    if (used) return page(400, 'This sign-in has already been used.');
    const err = u.searchParams.get('error');
    const returned = u.searchParams.get('state');
    // Aconex may leave state off an error. A code is only ever accepted with the right state.
    if (returned !== state && !(err && returned === null)) return page(400, 'This sign-in link is not valid. Start again from Claude.');
    used = true;
    if (err) {
      page(400, 'Aconex did not complete the sign-in. Return to Claude for details.');
      return finish({ error: `Aconex returned: ${err.slice(0, 200)}` });
    }
    try {
      const s = await tokenRequest(clientId, { grant_type: 'authorization_code', code: u.searchParams.get('code') || '', code_verifier: verifier, redirect_uri: redirect });
      if (!s.refreshToken) throw new Error('Aconex did not return a refresh token.');
      await complete(s, 'installed');
      page(200, 'You are signed in to Aconex. You can close this tab and return to Claude.');
      finish({ session: s });
    } catch (e) {
      page(500, 'Sign-in failed. Return to Claude for details.');
      finish({ error: e.code === 'invalid_client' ? `${e.message} Sign-in worked, but Aconex rejected this Client ID. In Lobby, check that its Type is Installed Application. If its page shows a Client Secret, it is the wrong type and a new client is needed.` : e.message });
    }
  });
  return { url, done, cancel: () => finish({ error: 'This sign-in was replaced by a newer one.' }) };
}

async function startSignIn(changeConnection) {
  if (cfg.configError) throw new Error(cfg.configError);
  if (changeConnection && pending) pending.cancel();
  // Known Installed Application: straight to the Aconex sign-in page. Otherwise ask for details first.
  pending ??= cfg.clientId && !cfg.userBound && !(changeConnection && !cfg.preset) ? await startBrowserSignIn(cfg.clientId) : await startSetup();
  openBrowser(pending.url);
  return pending;
}

function status() {
  const s = cfg.clientId ? load() : null;
  return {
    setUp: !!cfg.clientId && !cfg.configError,
    connectionType: !cfg.clientId ? undefined : cfg.userBound ? 'User-Bound: always acts as one Aconex user' : 'Personal sign-in',
    signedIn: !!s && (cfg.userBound || Date.now() < s.refreshIssued + REFRESH_LIFE),
    user: s?.user || undefined,
    aconexSite: s?.site || undefined,
    signInValidUntil: s && !cfg.userBound ? new Date(s.refreshIssued + REFRESH_LIFE).toISOString() : undefined,
    signInWaiting: !!pending,
  };
}

module.exports = { SignInRequired, accessToken, startSignIn, status, keepAlive, sleep };
