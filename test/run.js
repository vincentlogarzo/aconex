'use strict';
// End-to-end test: drives the real connector over stdin/stdout against a mock Aconex.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aconex-test-'));
const state = path.join(tmp, 'state');
// The app treats %APPDATA% as its own temporary space, so the test gives it a different one.
const appData = path.join(tmp, 'appdata');
const proj = path.join(tmp, 'Tower Park');
const proj2 = path.join(tmp, 'Second');
for (const d of [appData, proj, proj2]) fs.mkdirSync(d, { recursive: true });
const dl = path.join(proj, 'acx-data');
const PDF = Buffer.from('%PDF-1.4 mock file contents');
const jwt = (o) => `h.${Buffer.from(JSON.stringify(o)).toString('base64url')}.s`;

const m = { n: 0, access: null, refresh: null, refreshes: 0, log: [], challenge: null, throttle: 0, badField: false, trans: false, late: false, bodies: 0, closed: false, rev: false, files: 0, posts: [], draftStatus: 'Drafted', draftError: '', expired: false, expiresIn: 3600 };
const issue = () => {
  m.n++;
  m.access = jwt({ user_hat: 'test.user', user_site: 'https://au1.aconex.com', n: m.n });
  m.refresh = `refresh-token-${m.n}-mock-value`;
  return JSON.stringify({ access_token: m.access, token_type: 'Bearer', expires_in: m.expiresIn, refresh_token: m.refresh });
};
const err = (c) => `<?xml version="1.0"?><Error><ErrorCode>${c}</ErrorCode><ErrorDescription>desc</ErrorDescription></Error>`;

const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  const u = new URL(req.url, 'http://x');
  const reply = (s, b, h = {}) => { res.writeHead(s, h); res.end(b); };
  if (u.pathname === '/auth/token') {
    const p = new URLSearchParams(body);
    if (p.get('grant_type') === 'client_credentials') {
      m.cc = p;
      return req.headers.authorization === `Basic ${Buffer.from('ub:good-secret-value').toString('base64')}` && !p.has('client_id') ? reply(200, JSON.stringify({ access_token: JSON.parse(issue()).access_token, expires_in: 3600 })) : reply(401, '{"error":"invalid_client","error_description":"bad"}');
    }
    assert.equal(p.get('client_id'), 'cid');
    if (p.get('grant_type') === 'authorization_code') {
      const ok = crypto.createHash('sha256').update(p.get('code_verifier')).digest('base64url') === m.challenge && p.get('code') === 'thecode' && /^http:\/\/127\.0\.0\.1:\d+\/oauth2\/callback$/.test(p.get('redirect_uri'));
      return ok ? reply(200, issue()) : reply(400, '{"error":"invalid_grant"}');
    }
    m.refreshes++;
    if (m.expired || p.get('refresh_token') !== m.refresh) return reply(400, '{"error":"invalid_grant"}');
    return reply(200, issue());
  }
  if (req.method === 'POST') m.posts.push({ path: u.pathname, q: u.searchParams, type: req.headers['content-type'], body });
  m.log.push({ method: req.method, path: u.pathname, q: u.searchParams, accept: req.headers.accept });
  if (req.headers.authorization !== `Bearer ${m.access}`) return reply(401, '');
  if (m.throttle > 0) { m.throttle--; return reply(503, err('MAX_FREQUENCY_THROTTLE_LIMIT_REACHED')); }
  const P = '/api/projects';
  // Real Aconex only knows these services as version 2, and answers 404 without the version header.
  const isV2 = /application\/vnd\.aconex\.mail\.v2\+xml/.test(req.headers.accept || '');
  if (/\/schema\/|\/thread$/.test(u.pathname) && u.pathname.includes('/mail/') && !isV2) return reply(404, err('URL_UNKNOWN'));
  if ((u.pathname === `${P}/1/mail/schema/search` || u.pathname === `${P}/1/mail/10`) && !isV2) return reply(404, err('URL_UNKNOWN'));
  if (u.pathname === P) return reply(200, '<?xml version="1.0"?><ProjectResults TotalResults="2"><SearchResults><Project Active="true" AccessLevel="NORMAL"><ProjectId>1</ProjectId><ProjectName>Tower &amp; Park</ProjectName></Project><Project Active="true"><ProjectId>2</ProjectId><ProjectName>Bridge</ProjectName></Project></SearchResults></ProjectResults>');
  if (u.pathname === '/api/tasks/count') return reply(200, u.searchParams.get('projectid') === '2' ? '<Tasks totalCount="0"><Feature featureName="Mail"><Type typeName="responserequired-OVERDUE" totalCount="0"/></Feature></Tasks>' : '<Tasks totalCount="30"><Feature featureName="Mail"><Type typeName="unreadto" totalCount="4"/><Type typeName="responserequired-OVERDUE" totalCount="27"/></Feature><Feature featureName="Register"><Type typeName="awaitingreview" totalCount="1"/></Feature></Tasks>');
  if (u.pathname === `${P}/1/tasks` && req.method === 'GET') {
    if (u.searchParams.get('task_type') === 'awaitingreview') return reply(200, '<Tasks totalResultsOnPage="1"><Task><description>Review step</description><dueDate>2026-01-01T00:00:00Z</dueDate><referenceLabel>WF-2</referenceLabel><stepName>one step</stepName></Task></Tasks>');
    const n = u.searchParams.get('page_number') === '1' ? 25 : 2;
    return reply(200, `<Tasks totalResultsOnPage="${n}">${`<Task><AssignedByOrg>Walla</AssignedByOrg><Description>Door</Description><DueDate>2026-05-01T00:00:00Z</DueDate><ReferenceLabel>RFI-1</ReferenceLabel><MailId>10</MailId></Task>`.repeat(n)}</Tasks>`);
  }
  if (u.pathname === `${P}/1/mail/10/thread`) return reply(200, '<Thread ThreadId="10"><Mail MailId="10"><InRefTo MailId="10"/><Replies><Mail MailId="11"><InRefTo MailId="10"/><Replies><Mail MailId="12"><InRefTo MailId="10"/><ReplyType>REPLY</ReplyType></Mail></Replies><ReplyType>FORWARD</ReplyType></Mail></Replies><ReplyType>NEVER_RESPONDED</ReplyType></Mail></Thread>');
  if (u.pathname === `${P}/1/directory`) return reply(200, '<DirectorySearch TotalResults="1"><SearchResults><Directory><OrganizationName>Builders</OrganizationName><SearchResultType>USER_TYPE</SearchResultType><UserId>501</UserId><UserName>Tim Jones</UserName></Directory></SearchResults></DirectorySearch>');
  if (/\/mail\/(schema\/creation|10\/schema\/(reply|forward))$/.test(u.pathname)) {
    const f = (id, status, vals = '', rules = '') => `<F><Attributes><EntityField MandatoryStatus="${status}">${rules}</EntityField></Attributes><FieldName>${id} label</FieldName><Identifier>${id}</Identifier>${vals && `<SchemaValues>${vals}</SchemaValues>`}</F>`;
    const v = (id, name, extra = '') => `<SchemaValue>${id && `<Id>${id}</Id>`}${extra}<Value>${name}</Value></SchemaValue>`;
    const rfi = '<MandatoryRules><Rule><Identifier>MailTypeId</Identifier><SchemaValues><SchemaValue><Id>7</Id></SchemaValue></SchemaValues></Rule></MandatoryRules>';
    return reply(200, `<ComposeMailSchema>${f('MailTypeId', 'MANDATORY', v('7', 'Request For Information') + v('8', 'RFI Response') + v('13', 'Sample', '<Links><Link rel="mailFormFieldsSchema" href="/api/projects/1/customfields/context/1/subcontext/13/schema"/></Links>'))}${f('ResponseRequired', 'CONDITIONAL', v('1', 'Respond by'), rfi)}${f('ResponseRequiredDate', 'CONDITIONAL', '', rfi + '')}${f('ReasonForIssue', 'NOT_MANDATORY', v('4', 'Issued for Information'))}${f('Attribute1', 'MANDATORY', v('', 'Cladding &amp; Roof'))}${f('ToUserId', 'MANDATORY')}<MailTypes/></ComposeMailSchema>`);
  }
  if (u.pathname === `${P}/1/customfields/context/1/subcontext/13/schema`) return reply(200, '<CustomFields><CustomField identifier="Disc_singleSelect" mandatory="true" type="SINGLE_SELECT"><Label>Discipline</Label><Specifications><Specification name="options"><Option>Glazing</Option></Specification></Specifications></CustomField></CustomFields>');
  if (req.method === 'POST' && /^\/api\/projects\/1\/mail(\/10\/(reply|forward))?$/.test(u.pathname)) {
    if (m.draftError) return reply(400, err(m.draftError));
    return reply(200, `<SendMailResult sendStatus="${u.searchParams.get('is_draft') === 'true' ? m.draftStatus : 'Sent'}"><NewMailId>900</NewMailId></SendMailResult>`);
  }
  if (u.pathname === `${P}/1/mail`) {
    if (m.badField && u.searchParams.get('return_fields').includes('responsedate')) return reply(400, err('INVALID_RESULT_SET_FIELD'));
    // The unclosed <Read> tags copy the sample in Oracle's own guide.
    if (u.searchParams.get('page_number') !== '1') return reply(200, '<MailSearch TotalResults="52" TotalPages="2" CurrentPage="2"><SearchResults></SearchResults></MailSearch>');
    return reply(200, `<?xml version="1.0"?><MailSearch TotalResultsOnPage="2" TotalResults="52" TotalPages="2" PageSize="50" CurrentPage="1"><SearchResults><Mail MailId="10"><AllAttachmentCount>3</AllAttachmentCount><ToUsers><Recipient><OrganizationName>Builders</OrganizationName><Read>true<Read><Status>${m.closed ? "Responded" : "Overdue"}</Status><Name>Mr P O'Leary</Name></Recipient><Recipient><Name>Tim</Name></Recipient></ToUsers><MailNo>RFI-1</MailNo><SentDate>2026-12-14T01:00:00.000Z</SentDate><Subject>Door &amp; frame</Subject><Status>${m.closed ? 'Closed-Out' : 'Overdue'}</Status>${m.closed ? '<ClosedOutDetails><ClosedOutByOrganizationName>Builders</ClosedOutByOrganizationName><ClosedOutDate>2026-12-16T00:00:00.000Z</ClosedOutDate></ClosedOutDetails>' : ''}</Mail><Mail MailId="11"><MailNo>RFI-2</MailNo></Mail>${m.trans ? '<Mail MailId="20"><MailNo>T-1</MailNo></Mail><Mail MailId="21"><MailNo>T-2</MailNo></Mail><Mail MailId="22"><MailNo>T-3</MailNo></Mail>' : ''}</SearchResults></MailSearch>`);
  }
  if (u.pathname === `${P}/1/mail/schema/search`) return reply(200, '<?xml version="1.0"?><SearchMailSchema><SingleValueSchemaField><Identifier>subject</Identifier></SingleValueSchemaField><MultiValueSchemaField><Identifier>corrtypeid</Identifier><SchemaValues><SchemaValue><Id>7</Id><Value>Request For Information</Value></SchemaValue><SchemaValue><Id>8</Id><Value>RFI Response</Value></SchemaValue></SchemaValues></MultiValueSchemaField></SearchMailSchema>');
  if (u.pathname === `${P}/1/mail/11`) { m.bodies++; return reply(200, '<Mail MailId="11"><MailNo>RFI-2</MailNo><ConfidentialFlag>1</ConfidentialFlag><Subject>Private matter</Subject><MailData>hidden words</MailData></Mail>'); }
  const trans = { 20: ['T-1', 'Hi All,\n\nPlease find attached the report.\n\nRegards,\nBob', '77'], 21: ['T-2', 'A100 is no longer in use', '77'], 22: ['T-3', 'Please find attached.', '999'] }[u.pathname.split('/mail/')[1]];
  if (trans) {
    m.bodies++;
    return reply(200, `<Mail MailId="${u.pathname.split('/').pop()}"><MailNo>${trans[0]}</MailNo><CorrespondenceType>Transmittal</CorrespondenceType><Subject>Docs</Subject><SentDate>2026-11-02T00:00:00.000Z</SentDate><MailData>${trans[1]}</MailData><Attachments><RegisteredDocumentAttachment attachmentId="b${trans[2]}"><DocumentNo>X-${trans[2]}</DocumentNo><FileName>x.pdf</FileName><Revision>B</Revision><RegisteredAs>${trans[2]}</RegisteredAs></RegisteredDocumentAttachment></Attachments></Mail>`);
  }
  if (u.pathname === `${P}/1/register/schema`) return reply(200, '<RegisterSchema><SearchSchemaFields>' + [['docno', 'Document No'], ['nolist', 'Not listable'], ['selectList1', 'Building']].map(([i, n]) => `<F><Identifier>${i}</Identifier><FieldName>${n}</FieldName></F>`).join('') + '</SearchSchemaFields></RegisterSchema>');
  if (u.pathname === `${P}/1/register` && /nolist/.test(u.searchParams.get('return_fields'))) return reply(400, err('INVALID_RESULT_SET_FIELD').replace('desc', 'The requested field "NOLIST" is unknown or is not a result set field'));
  if (u.pathname === `${P}/1/mail/10`) m.bodies++;
  if (u.pathname === `${P}/1/mail/10`) return reply(200, `<?xml version="1.0"?><Mail MailId="10"><Attachments><LocalFileAttachment attachmentId="a1"><FileSize>5</FileSize><FileName>..\\..\\evil.pdf</FileName></LocalFileAttachment><RegisteredDocumentAttachment attachmentId="a2"><DocumentNo>D-7</DocumentNo><FileName>enc.pdf</FileName></RegisteredDocumentAttachment><RegisteredDocumentAttachment><FileName>secret.pdf</FileName></RegisteredDocumentAttachment><MailAttachment><MailId>9</MailId><Subject>Old</Subject></MailAttachment></Attachments><MailData>&lt;style&gt;x{}&lt;/style&gt;&lt;p&gt;Hello &amp;amp; welcome&lt;/p&gt;&lt;ul&gt;&lt;li&gt;One&lt;/li&gt;&lt;/ul&gt;${'z'.repeat(21000)}</MailData><MailNo>RFI/1</MailNo><FromUserDetails><UserId>501</UserId><Name>Tim Jones</Name></FromUserDetails><SentDate>2026-12-01T00:00:00.000Z</SentDate><ResponseRequired><ResponseRequiredDate>2026-12-20T00:00:00.000Z</ResponseRequiredDate></ResponseRequired></Mail>`);
  if (/attachments\/|register\/\d/.test(u.pathname)) m.files++;
  if (u.pathname === `${P}/1/mail/10/attachments/a1`) return reply(200, PDF, { 'Content-Disposition': 'attachment; filename="..\\..\\evil.pdf"' });
  if (u.pathname === `${P}/1/mail/10/attachments/a2`) return reply(200, PDF.toString('base64'), { 'Content-Disposition': "attachment; filename=\"x.pdf\"; filename*=UTF-8''Plan%20%C3%A9.pdf" });
  if (u.pathname === `${P}/1/register`) return reply(200, `<?xml version="1.0"?><RegisterSearch TotalResults="1" TotalPages="1" CurrentPage="1"><SearchResults><Document DocumentId="77"><DocumentNumber>D-1</DocumentNumber><Title>=Door, "main"</Title><Revision>B</Revision><Author></Author><Current>${!m.rev}</Current><VersionNumber>1</VersionNumber><DateModified>2026-11-01T00:00:00.000Z</DateModified><DocumentType>Report</DocumentType><Discipline>ESD</Discipline><DocumentStatus>${m.rev ? 'Superseded' : 'Issued'}</DocumentStatus><Filename>whatever.pdf</Filename><FileSize>${PDF.length}</FileSize><TrackingId>5</TrackingId><PrintSize>A1</PrintSize><SelectList1>Tower &amp; Podium</SelectList1></Document>${m.rev ? '<Document DocumentId="79"><DocumentNumber>D-1</DocumentNumber><Title>Door</Title><Revision>C</Revision><Current>true</Current><VersionNumber>2</VersionNumber><DateModified>2026-12-05T00:00:00.000Z</DateModified><DocumentType>Report</DocumentType><TrackingId>5</TrackingId><Filename>c.pdf</Filename><FileSize>5</FileSize></Document>' : ''}${m.late ? `<Document DocumentId="81"><DocumentNumber>E-1</DocumentNumber><Title>Energy report</Title><Revision>A</Revision><Current>true</Current><VersionNumber>1</VersionNumber><DateModified>2026-01-05T00:00:00.000Z</DateModified><DocumentType>Report</DocumentType><Author>Engineers</Author><Filename>e.pdf</Filename><FileSize>${PDF.length}</FileSize></Document>` : ''}<Document DocumentId="80"><DocumentNumber>S-9</DocumentNumber><Title>Secret fee</Title><Confidential>true</Confidential><Filename>s.pdf</Filename></Document></SearchResults></RegisterSearch>`);
  if (u.pathname === `${P}/1/register/77`) return reply(200, PDF, { 'Content-Disposition': 'attachment; filename="D-1.pdf"' });
  if (u.pathname === `${P}/1/register/81`) return reply(200, PDF, { 'Content-Disposition': 'attachment; filename="e.pdf"' });
  if (u.pathname === `${P}/1/register/78`) return reply(400, err('CANNOT_DOWNLOAD_EMPTY_DOCUMENT'));
  // Workflows, as in Oracle's Workflows API guide. Without the workflow header the mock refuses.
  if (u.pathname.startsWith(`${P}/1/workflows`)) {
    if (u.pathname.endsWith('/download')) { m.files++; return reply(200, PDF, { 'Content-Disposition': 'attachment; filename="review-notes.pdf"' }); }
    if (!/application\/vnd\.aconex\.workflow\.v1\+xml/.test(req.headers.accept || '')) return reply(404, err('URL_UNKNOWN'));
    if (u.pathname.endsWith('/supplementary-files')) {
      return u.pathname.includes('/9002/') ? reply(401, err('UNAUTHORIZED_USER')) : reply(200, '<?xml version="1.0"?><WorkflowSupplementaryFiles><TotalCount>1</TotalCount><SupplementaryFile><SupplementaryFileId>7001</SupplementaryFileId><FileName>review-notes.pdf</FileName><FileType>pdf</FileType></SupplementaryFile></WorkflowSupplementaryFiles>');
    }
    m.wf = u;
    const wf = (id, no, doc, rev, track, step) => `<Workflow WorkflowId="${id}"><Assignees><Assignee><OrganizationId>3</OrganizationId><OrganizationName>Builder Co</OrganizationName><Name>Tim Jones</Name><UserId>501</UserId></Assignee></Assignees><Comments></Comments><DateCompleted></DateCompleted><DateDue>2026-12-10T00:00:00.000Z</DateDue><DateIn>2026-12-01T00:00:00.000Z</DateIn><DaysLate>${step === 'Overdue' ? 3 : 0}</DaysLate><DocumentNumber>${doc}</DocumentNumber><DocumentRevision>${rev}</DocumentRevision><DocumentTitle>Door &amp; frame</DocumentTitle><DocumentTrackingId>${track}</DocumentTrackingId><DocumentVersion>1</DocumentVersion><Duration>1.0</Duration><FileName>${doc}.pdf</FileName><FileSize>27</FileSize><Initiator><OrganizationId>4</OrganizationId><OrganizationName>Tower Co</OrganizationName><Name>Ann Lee</Name><UserId>502</UserId></Initiator><OriginalDueDate>2026-12-10T00:00:00.000Z</OriginalDueDate><ReasonForIssue>Issued for Approval</ReasonForIssue><StepName>${step === 'Forecast' ? 'Step 2' : 'Step 1'}</StepName><StepOutcome>Pending Action</StepOutcome><StepStatus>${step}</StepStatus><WorkflowName>Design review</WorkflowName><WorkflowNumber>${no}</WorkflowNumber><WorkflowStatus>In Progress</WorkflowStatus><WorkflowTemplate>Two step</WorkflowTemplate></Workflow>`;
    let flows = [wf(9001, 'WF-000031', 'D-1', 'B', 5, 'Overdue'), wf(9003, 'WF-000031', 'D-1', 'B', 5, 'Forecast'), wf(9002, 'WF-000032', 'X-9', 'A', 99, 'Current')];
    if (u.pathname.endsWith('/search')) flows = flows.filter((w) => u.searchParams.get('workflow_number').split(',').some((n) => w.includes(`<WorkflowNumber>${n}<`)));
    return reply(200, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><WorkflowSearch TotalResultsOnPage="${flows.length}" TotalResults="${flows.length}" TotalPages="1" PageSize="${u.searchParams.get('page_size')}" CurrentPage="${u.searchParams.get('page_number')}"><SearchResults>${flows.join('')}</SearchResults></WorkflowSearch>`);
  }
  return reply(400, err('PROJECT_NOT_FOUND'));
});

const asks = { n: 0 };
function client(env, roots = []) {
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'aconex', 'server', 'start.js')], { env: { ...process.env, ACONEX_STATE_DIR: state, APPDATA: appData, LOCALAPPDATA: appData, CLAUDE_PROJECT_DIR: proj, ACONEX_NO_BROWSER: '1', ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  let buf = '';
  let n = 0;
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (msg.method === 'roots/list') { asks.n++; p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { roots } })}\n`); } else waiting.get(msg.id)?.(msg);
    }
  });
  const rpc = (method, params) => new Promise((r) => { const id = ++n; waiting.set(id, r); p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  const call = async (name, args = {}) => {
    const { result } = await rpc('tools/call', { name, arguments: args });
    const t = result.content[0].text;
    return result.isError ? { error: t } : JSON.parse(t);
  };
  return { rpc, call, stop: () => p.stdin.end() };
}

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log(`ok   ${name}`); };

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = { ACONEX_CLIENT_ID: 'cid', ACONEX_LOBBY_URL: base, ACONEX_API_URL: base };
  const c = client(env);

  await test('handshake and tool list', async () => {
    const r = await c.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.equal(r.result.serverInfo.name, 'aconex');
    assert.match(r.result.instructions, /make sure which Aconex project the user means, before anything else/);
    assert.equal((await c.rpc('tools/list')).result.tools.length, 24);
    assert.equal((await c.rpc('nope')).error.code, -32601);
  });
  await test('new computer is told to sign in', async () => {
    const x = client({ ACONEX_CLIENT_ID: '' });
    assert.match((await x.call('aconex_list_projects')).error, /not been connected.*aconex_sign_in/);
    assert.equal((await x.call('aconex_status')).setUp, false);
    x.stop();
  });
  await test('asks for sign-in when signed out', async () => assert.match((await c.call('aconex_list_projects')).error, /Sign-in required/));
  await test('browser sign-in: PKCE, forged state rejected, session saved', async () => {
    // First call waits 40s then hands back the link, as it would for a slow user.
    const w = await c.call('aconex_sign_in');
    assert.equal(w.waiting, true);
    const u = new URL(w.link);
    m.challenge = u.searchParams.get('code_challenge');
    const cb = u.searchParams.get('redirect_uri');
    assert.equal((await fetch(`${cb}?code=thecode&state=forged`)).status, 400);
    assert.equal((await c.call('aconex_status')).signedIn, false);
    assert.equal((await fetch(`${cb}?code=thecode&state=${u.searchParams.get('state')}`)).status, 200);
    const s = await c.call('aconex_status');
    assert.equal(s.signedIn, true);
    assert.equal(s.user, 'test.user');
  });
  await test('saved session does not hold tokens in plain text (Windows)', async () => {
    if (process.platform === 'win32') { const raw = fs.readFileSync(path.join(state, "session.json"), "utf8"); assert(JSON.parse(raw).dpapi); assert(!raw.includes(m.refresh)); }
  });
  await test('projects: list and filter', async () => {
    assert.equal((await c.call('aconex_list_projects')).count, 2);
    assert.equal((await c.call('aconex_list_projects', { name_contains: 'park' })).projects[0].name, 'Tower & Park');
  });
  await test('folder rule: nothing but status and sign-in without a project folder', async () => {
    const n = m.log.length;
    for (const [dir, why] of [[undefined, /no project folder is attached/], ['', /no project folder/], [path.join(appData, 'scratch'), /temporary folder/], [os.homedir(), /general folder/], [path.parse(tmp).root, /general folder/], [path.join(tmp, 'gone'), /cannot be opened/]]) {
      if (dir === path.join(appData, 'scratch')) fs.mkdirSync(dir);
      const e = { ...env, CLAUDE_PROJECT_DIR: dir };
      const x = client(e);
      for (const t of ['aconex_list_projects', 'aconex_search_mail', 'aconex_waiting_on_me']) assert.match((await x.call(t)).error, why);
      assert.match((await x.call('aconex_save_draft', { mail_type: 'x', subject: 'x', body: 'x' })).error, why);
      const st = await x.call('aconex_status');
      assert.equal(st.projectFolder, null);
      assert.equal(st.signedIn, true);
      x.stop();
    }
    assert.equal(m.log.length, n);
  });
  await test('folder rule: attached folders reported by Claude are used', async () => {
    const { pathToFileURL } = require('url');
    const x = client({ ...env, CLAUDE_PROJECT_DIR: '' }, [{ uri: pathToFileURL(appData).href }, { uri: pathToFileURL(proj2).href }]);
    await x.rpc('initialize', { capabilities: { roots: {} } });
    assert.equal((await x.call('aconex_status')).projectFolder, proj2);
    assert(asks.n > 0);
    x.stop();
  });
  await test('folder named in the chat: Aconex subfolder used, nothing remembered, made only when agreed', async () => {
    const x = client({ ...env, CLAUDE_PROJECT_DIR: '' });
    await x.rpc('initialize', { capabilities: {} });
    const tools = (await x.rpc('tools/list')).result.tools;
    assert(tools.find((t) => t.name === 'aconex_search_mail').inputSchema.properties.project_folder);
    assert(!tools.find((t) => t.name === 'aconex_sign_in').inputSchema.properties.project_folder);
    const none = await x.call('aconex_status');
    assert.equal(none.projectFolder, null);
    assert.match(none.foldersChecked.join(' '), /does not tell plugins which folders are attached.*No Code tab/);
    assert.match(none.next, /no project folder is attached.*project_folder/);
    assert.match(none.next, /did not clearly name the Aconex project, ask for that in the same question/);
    // A job folder with an Aconex subfolder: that subfolder is used, for that call only.
    const job = path.join(tmp, '1805A Job');
    const aq = path.join(job, 'Aconex');
    fs.mkdirSync(aq, { recursive: true });
    assert.equal((await x.call('aconex_status', { project_folder: job })).projectFolder, aq);
    assert.equal((await x.call('aconex_status', { project_folder: aq })).projectFolder, aq);
    assert.equal((await x.call('aconex_list_projects', { project_folder: job })).count, 2);
    assert.match((await x.call('aconex_list_projects')).error, /no project folder is attached/);
    // Unsafe or missing folders are refused, and nothing is made unless the user agreed.
    const gone = path.join(tmp, 'New job');
    for (const [dir, why] of [['Second', /not a full path/], [os.homedir(), /general folder/], [path.join(appData, 'x'), /temporary folder/], [process.env.SystemRoot || os.homedir(), /system folder|general folder/], [path.join(gone, 'Aconex'), /cannot be opened.*create_aconex_folder/]]) {
      assert.match((await x.call('aconex_list_projects', { project_folder: dir })).error, why);
      assert.match((await x.call('aconex_status', { project_folder: dir })).problem, why);
    }
    assert.match((await x.call('aconex_link_project', { project_id: '1', project_folder: path.join(gone, 'Aconex'), create_aconex_folder: true })).error, /was not created.*does not exist/);
    assert(!fs.existsSync(gone));
    assert.match((await x.call('aconex_list_projects', { project_folder: job, create_aconex_folder: true })).error, /Unknown input: create_aconex_folder/);
    // A job folder without one: an Aconex subfolder is suggested, then made and linked once agreed.
    const job2 = path.join(tmp, '1806 Job');
    fs.mkdirSync(job2);
    const st = await x.call('aconex_status', { project_folder: job2 });
    assert.equal(st.projectFolder, job2);
    assert.equal(st.suggestedFolder, path.join(job2, 'Aconex'));
    assert.match(st.next, /create_aconex_folder/);
    assert.match(st.next, /did not clearly name the project, ask them which one before anything else/);
    const r = await x.call('aconex_link_project', { project_id: '1', project_folder: job2, create_aconex_folder: true });
    assert.equal(r.projectFolder, path.join(job2, 'Aconex'));
    const linkedSt = await x.call('aconex_status', { project_folder: job2 });
    assert.equal(linkedSt.linkedProject.name, 'Tower & Park');
    assert.match(linkedSt.next, /^Working on Tower & Park\..*named a different project, stop and ask/);
    // A folder named in the call comes before the attached one.
    assert.equal((await c.call('aconex_status', { project_folder: job2 })).projectFolder, path.join(job2, 'Aconex'));
    x.stop();
  });
  await test('one Aconex project per folder: link first, then no switching by accident', async () => {
    assert.match((await c.call('aconex_search_mail')).error, /not linked.*aconex_link_project/);
    assert.equal((await c.call('aconex_status')).linkedProject, null);
    assert.match((await c.call('aconex_link_project', { project_id: '99' })).error, /do not have access/);
    assert.equal((await c.call('aconex_link_project', { project_id: '1' })).project, 'Tower & Park');
    assert.match((await c.call('aconex_link_project', { project_id: '2' })).error, /already linked to Tower & Park/);
    assert.equal((await c.call('aconex_status')).linkedProject.projectId, '1');
    fs.writeFileSync(path.join(proj2, 'aconex-project.json'), '{"aconexProjectId":"../2"}');
    const x = client({ ...env, CLAUDE_PROJECT_DIR: proj2 });
    assert.match((await x.call('aconex_search_mail')).error, /damaged/);
    assert.equal((await x.call('aconex_link_project', { project_id: '2', replace: true })).project, 'Bridge');
    x.stop();
  });
  await test('mail search: dates, query, paging, malformed sample XML', async () => {
    const r = await c.call('aconex_search_mail', { from_date: '2026-12-09', to_date: '2026-12-16', query: 'subject:door OR subject:frame' });
    assert.equal(m.log.at(-1).q.get('search_query'), 'sentdate:[20261209 TO 20261216] AND (subject:door OR subject:frame)');
    assert.equal(r.total, 52);
    assert.equal(r.totalPages, 2);
    assert.equal(r.mail.length, 2);
    assert.equal(r.mail[0].subject, 'Door & frame');
    assert.equal(r.mail[0].to.length, 2);
    assert.equal(r.mail[0].attachments, 3);
  });
  await test('mail type filter: names become project IDs, unknown names explained', async () => {
    assert.deepEqual((await c.call('aconex_list_mail_types')).mailTypes, ['Request For Information', 'RFI Response']);
    await c.call('aconex_search_mail', { mail_types: ['request for information', 'RFI Response'], from_date: '2026-12-09' });
    assert.equal(m.log.at(-1).q.get('search_query'), '(corrtypeid:(7 OR 8)) AND (sentdate:[20261209 TO 20991231])');
    await c.call('aconex_search_mail', { mail_types: ['RFI Response'] });
    assert.equal(m.log.at(-1).q.get('search_query'), 'corrtypeid:(8)');
    assert.match((await c.call('aconex_search_mail', { mail_types: ['RFI'] })).error, /It has: Request For Information/);
  });
  await test('mail search falls back when a project has fields switched off', async () => {
    m.badField = true;
    assert.match((await c.call('aconex_search_mail')).note, /not enabled/);
    m.badField = false;
  });
  await test('read mail: text, due date, attachments, long body', async () => {
    const r = await c.call('aconex_read_mail', { mail_id: '10' });
    assert(r.body.startsWith('Hello & welcome\n\n- One'), r.body.slice(0, 40));
    assert.equal(r.responseDue, '2026-12-20T00:00:00.000Z');
    assert.equal(r.attachments.length, 4);
    assert.equal(r.nextBodyOffset, 20000);
    const rest = await c.call('aconex_read_mail', { mail_id: '10', body_offset: 20000 });
    assert(rest.body.length > 900 && rest.nextBodyOffset === undefined);
  });
  await test('mail attachments: safe names, base64 decoded, skips reported, no duplicates', async () => {
    const r = await c.call('aconex_download_mail_attachments', { mail_id: '10' });
    assert.equal(r.downloaded.length, 2, JSON.stringify(r));
    assert.equal(path.relative(fs.realpathSync(dl), r.folder), path.join('mail', 'RFI_1'));
    assert.equal(r.skipped.length, 2);
    for (const f of r.downloaded) {
      assert(f.file.startsWith(fs.realpathSync(dl)), f.file);
      assert(fs.readFileSync(f.file).equals(PDF));
    }
    assert(r.downloaded[1].file.endsWith('Plan é.pdf'));
    const again = await c.call('aconex_download_mail_attachments', { mail_id: '10' });
    assert(again.downloaded.every((f) => f.alreadyInLibrary));
  });
  await test('documents: search, download, failure reported per file', async () => {
    const s = await c.call('aconex_search_documents', { query: 'title:door' });
    assert.equal(s.documents[0].DocumentId, '77');
    const r = await c.call('aconex_download_documents', { document_ids: ['77', '78'], subfolder: '../../outside' });
    assert.equal(r.downloaded.length, 1);
    assert.match(r.failed[0].reason, /no file attached/);
    assert(r.downloaded[0].file.startsWith(fs.realpathSync(dl)));
  });
  const lib = (f) => path.join(proj, 'acx-data', f);
  const catalogue = () => fs.readFileSync(lib('catalogue.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  await test('library: one update collects mail text and the register, leaving confidential items out', async () => {
    const r = await c.call('aconex_update_library');
    assert.equal(r.running, false, JSON.stringify(r));
    assert.equal(r.error, undefined);
    assert.equal(r.problems, undefined);
    const all = catalogue();
    assert.deepEqual(all.map((x) => x.id).sort(), ['document:77', 'document:80', 'mail:10', 'mail:11']);
    const raw = fs.readFileSync(lib('catalogue.jsonl'), 'utf8') + fs.readFileSync(lib('timeline.csv'), 'utf8');
    assert(!/Private matter|hidden words|Secret fee/.test(raw));
    const mail = all.find((x) => x.id === 'mail:10');
    assert.equal(mail.status, 'Overdue');
    assert.deepEqual(mail.mailboxes, ['inbox', 'sentbox']);
    const md = fs.readFileSync(lib(mail.textPath), 'utf8');
    assert(md.startsWith('---\nsource: "Aconex"\nid: "mail:10"'), md.slice(0, 60));
    assert(md.includes('\n---\n\nHello & welcome'));
    assert(md.trim().length > 21000); // The whole body, not one page of it.
    assert(fs.existsSync(lib('README.md')) && !fs.existsSync(lib('.library.lock')));
    assert.equal((await c.call('aconex_library_status')).confidentialLeftOut, 2);
  });
  await test('library: timeline is in order and safe to open in Excel', async () => {
    const lines = fs.readFileSync(lib('timeline.csv'), 'utf8').replace(/^\uFEFF/, '').trim().split('\r\n');
    assert.deepEqual(lines.slice(1).map((l) => l.split(',')[2]), ['Document registered', 'Mail sent', 'Response due']);
    assert(lines[1].includes('"\'=Door, ""main"""'), lines[1]);
  });
  await test('library: a second update fetches no mail text again, but notices changes', async () => {
    const n = m.bodies;
    m.closed = true;
    m.rev = true;
    const r = await c.call('aconex_update_library');
    assert.equal(m.bodies, n);
    assert.equal(r.newMail, 0);
    assert.equal(r.newDocumentRevisions, 1);
    const by = Object.fromEntries(catalogue().map((x) => [x.id, x]));
    assert.equal(by['mail:10'].statusHistory[0].to, 'Closed-Out');
    assert.equal(by['document:77'].current, false);
    assert.equal(by['document:79'].current, true);
    const t = fs.readFileSync(lib('timeline.csv'), 'utf8');
    assert(/Closed out/.test(t) && /Revision registered,D-1,C/.test(t) && /Overdue to Closed-Out/.test(t));
  });
  await test('library: reads and downloads use what is already there', async () => {
    let n = m.log.length;
    const r = await c.call('aconex_read_mail', { mail_id: '10' });
    assert.match(r.readFrom, /Project library/);
    assert(r.body.startsWith('Hello & welcome') && r.nextBodyOffset === 20000);
    assert.equal(r.mailNo, 'RFI/1');
    assert.equal(m.log.length, n);
    assert.equal((await c.call('aconex_read_mail', { mail_id: '10', latest: true })).readFrom, 'Aconex');
    assert.equal(catalogue().find((x) => x.id === 'mail:10').attachments.filter((x) => x.file).length, 2); // Kept after reading again.
    assert.equal((await c.call('aconex_read_mail', { mail_id: '11' })).readFrom, 'Aconex');
    assert(!fs.readFileSync(lib('catalogue.jsonl'), 'utf8').includes('Private matter'));
  });
  await test('library: search words, filters and superseded revisions without contacting Aconex', async () => {
    const n = m.log.length;
    const r = await c.call('aconex_search_library', { words: '"hello & welcome" rfi' });
    assert.equal(r.found, 1);
    assert.match(r.results[0].snippet, /Hello/);
    assert(fs.existsSync(r.results[0].file));
    assert.equal((await c.call('aconex_search_library', { words: 'door', kind: 'document' })).found, 1);
    assert.equal((await c.call('aconex_search_library', { kind: 'document', include_superseded: true, oldest_first: true })).results[0].revision, 'B');
    assert.equal((await c.call('aconex_search_library', { words: 'hidden' })).found, 0);
    assert.equal(m.log.length, n);
  });
  await test('library: files are sized first, downloaded on request, and never twice', async () => {
    const n = m.files;
    const ask = { include: ['documents', 'mail_attachments'], include_superseded: true };
    const e = await c.call('aconex_collect_files', ask);
    assert.equal(e.started, false);
    assert.equal(e.filesToDownload, 2, JSON.stringify(e));
    assert.equal(e.alreadyInLibrary, 2);
    assert.equal(e.leftOut.confidential, 1);
    assert.equal(m.files, n);
    assert.match((await c.call('aconex_collect_files', { include: ['documents'], document_types: ['Plan'] })).error, /It has: Report/);
    const r = await c.call('aconex_collect_files', { ...ask, start: true });
    assert.equal(r.downloaded, 1, JSON.stringify(r));
    assert.equal(r.problems.count, 1); // The mock has no file for revision C.
    const d = catalogue().find((x) => x.id === 'document:77');
    assert.equal(d.file, 'docs/D-1 [B].pdf');
    assert.equal(d.sha256, crypto.createHash('sha256').update(PDF).digest('hex'));
    const before = m.files;
    const again = await c.call('aconex_download_documents', { document_ids: ['77'] });
    assert.equal(again.downloaded[0].alreadyInLibrary, true);
    assert.equal(m.files, before);
  });
  await test('library: one session updates at a time, and paths outside it are refused', async () => {
    fs.writeFileSync(lib('.library.lock'), 'other');
    assert.match((await c.call('aconex_update_library')).error, /Another Claude session/);
    const old = new Date(Date.now() - 300000);
    fs.utimesSync(lib('.library.lock'), old, old);
    assert.equal((await c.call('aconex_update_library')).error, undefined);
    const good = fs.readFileSync(lib('catalogue.jsonl'), 'utf8');
    fs.writeFileSync(lib('catalogue.jsonl'), good.replace('docs/D-1 [B].pdf', '../aconex-project.json') + 'damaged{\n');
    const r = await c.call('aconex_search_library', { kind: 'document', include_superseded: true, oldest_first: true });
    assert.equal(r.results[0].file, undefined);
    fs.writeFileSync(lib('catalogue.jsonl'), good);
    assert.match((await c.call('aconex_link_project', { project_id: '2', replace: true })).error, /library in this folder belongs to Tower & Park/);
  });
  // Reads a workbook back into rows of text, so the test does not rely on the code that wrote it.
  const readBook = (file) => {
    const b = fs.readFileSync(file);
    const files = {};
    for (let at = b.readUInt32LE(b.length - 6), n = b.readUInt16LE(b.length - 12); n > 0; n--) {
      const len = b.readUInt16LE(at + 28);
      const off = b.readUInt32LE(at + 42);
      const start = off + 30 + b.readUInt16LE(off + 26) + b.readUInt16LE(off + 28);
      files[b.toString('utf8', at + 46, at + 46 + len)] = require('zlib').inflateRawSync(b.subarray(start, start + b.readUInt32LE(at + 20))).toString();
      at += 46 + len;
    }
    const un = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    const sheets = {};
    [...files['xl/workbook.xml'].matchAll(/<sheet name="([^"]+)"/g)].forEach(([, name], i) => {
      const rows = [...files[`xl/worksheets/sheet${i + 1}.xml`].matchAll(/<row r="\d+">(.*?)<\/row>/gs)].map(([, r]) => Object.fromEntries([...r.matchAll(/<c r="([A-Z]+)\d+"[^>]*>(?:<v>(.*?)<\/v>|<is><t[^>]*>(.*?)<\/t><\/is>)<\/c>/gs)].map((c) => [c[1], un(c[2] ?? c[3])])));
      const [head, ...data] = rows;
      sheets[name] = data.map((r) => Object.fromEntries(Object.entries(head).map(([k, title]) => [title, r[k]])));
    });
    return { sheets, files };
  };
  await test('register: Excel sheets for documents, revisions, attachments and mail', async () => {
    const { sheets, files } = readBook(lib('Aconex register.xlsx'));
    assert.deepEqual(Object.keys(sheets), ['Documents', 'All revisions', 'Mail attachments', 'Mail', 'About']);
    assert.deepEqual(sheets.Documents.map((r) => r.Revision), ['C']);
    const [c, b] = sheets['All revisions'];
    assert.equal(c['Current revision'], 'Yes');
    assert.equal(b.Title, '=Door, "main"');
    assert.equal(b['Superseded by'], 'C');
    assert.equal(b['Revisions held'], '2');
    assert.equal(b['Sheet size'], 'A1');
    assert.equal(b.Building, 'Tower & Podium'); // A custom field, under the project's own name for it.
    const d = new Date('2026-11-01T00:00:00.000Z');
    assert.equal(Math.round((Number(b['Registered or modified']) - 25569) * 1440), Math.round(d.getTime() / 60000) - d.getTimezoneOffset());
    assert.equal(sheets['Mail attachments'].length, 4);
    assert.equal(sheets['Mail attachments'].find((r) => r['Document no'] === 'D-7')['In register'], 'No');
    assert.equal(sheets.Mail.length, 1);
    assert(files['xl/worksheets/_rels/sheet2.xml.rels'].includes('Target="docs/D-1%20%5BB%5D.pdf"'));
    assert(!JSON.stringify(sheets).includes('Secret fee'));
  });
  await test('transmittals: pure deliveries are left out once, anything that says more or is not in the register stays', async () => {
    m.trans = true;
    const r = await c.call('aconex_update_library');
    assert.equal(r.newMail, 2, JSON.stringify(r));
    assert.equal(r.transmittalsLeftOut, 1);
    assert.deepEqual(catalogue().filter((x) => x.kind === 'mail').map((x) => x.number || x.id).sort(), ['RFI-2', 'RFI/1', 'T-2', 'T-3']);
    assert(!fs.existsSync(lib('mail/T-1.md')) && fs.existsSync(lib('mail/T-2.md')));
    assert(!fs.readFileSync(lib('timeline.csv'), 'utf8').includes('T-1'));
    const { sheets } = readBook(lib('Aconex register.xlsx'));
    assert.equal(sheets['All revisions'].find((x) => x.Revision === 'B')['Delivered by transmittal'], 'T-2; T-1');
    const n = m.bodies;
    assert.equal((await c.call('aconex_update_library')).newMail, 0);
    assert.equal(m.bodies, n);
    assert.equal((await c.call('aconex_read_mail', { mail_id: '20' })).readFrom, 'Aconex'); // Still readable on request.
    assert(!catalogue().some((x) => x.id === 'mail:20'));
    m.trans = false;
  });
  await test('transmittals: the wording rule', async () => {
    const { onlyDelivers, canIgnore } = require('../aconex/server/transmittals');
    assert(canIgnore({ type: 'Transmittal', subject: 'Level 1 panels', attachments: [] }, 'fyi'));
    assert(!canIgnore({ type: 'Transmittal', subject: 'Level 1 panels no longer in use', attachments: [] }, 'fyi'));
    for (const t of ['', 'Please find attached.', 'Hi All,\n\nUploading the 30% CD drawings.\n\nJo Lee Associate\n30 Example Street, Perth, WA 6160 T+61 893364545', 'Jo and Al,\n\nSee attached core drawings.\nPlease don’t hesitate to contact me should you require anything further.', 'Yours faithfully,\nBob\nThis email must not be copied.', 'fyi,\n\nRegards,\nJo\n\nFrom: Al\nSent: 1/05/2026\nTo: Jo\nMail Number: A-1\nSubject: Must review\n\nHi Jo,\n\nPlease find attached the shop drawings.\n\nRegards,\nAl']) assert(onlyDelivers(t), t);
    for (const t of ['Please see attached. A100 must not be used.', 'Please find attached for your comment.', 'See attached, just moving the riser.', 'Attached. If you need the old one, A100 is void.', 'See attached. The U-value is 2.1.', 'Attached.\nRegards,\nBob\nPS: A100 is void', 'Attached.\nThanks, A100 is void', 'Attached.\nRegards\nFrom: Jo\nSent: Monday\nOlder mail', 'fyi,\nRegards,\nJo\nFrom: Al\nSent: Monday\nTo: Jo\nSubject: Doors\n\nAttached. D-1 is no longer in use.']) assert(!onlyDelivers(t), t);
  });
  const everything = path.join(tmp, 'All jobs');
  fs.mkdirSync(path.join(everything, '25025 Tower'), { recursive: true });
  const many = client({ ...env, CLAUDE_PROJECT_DIR: everything });
  const finishAll = async (a) => { let r; do r = await many.call('aconex_update_all_projects', a); while (r.running); return r; };
  await test('all projects: set up once, in job folders that stay separate', async () => {
    assert.match((await many.call('aconex_update_all_projects')).error, /not set up for all projects/);
    for (const f of ['../Second', '.', 'C:/Windows']) assert.match((await many.call('aconex_set_up_all_projects', { projects: [{ project_id: '1', folder: f }] })).error, /not inside this folder/);
    assert(!fs.existsSync(path.join(everything, 'aconex-projects.json')));
    const first = await many.call('aconex_set_up_all_projects', { projects: [{ project_id: '1', folder: '25025 Tower' }] });
    assert.deepEqual(first.leftOut, ['Bridge']);
    const r = await many.call('aconex_set_up_all_projects');
    assert.deepEqual(r.projects.map((p) => [p.folder, p.newFolder]), [['25025 Tower', false], ['Bridge', true]]);
    assert.match((await many.call('aconex_link_project', { project_id: '1' })).error, /covers several projects/);
    assert.match((await many.call('aconex_search_mail')).error, /Give project as one of: Tower & Park; Bridge/);
    assert.match((await many.call('aconex_search_mail', { project: 'Museum' })).error, /no project called/);
    assert.match((await c.call('aconex_search_mail', { project: 'Bridge' })).error, /leave project out/);
    assert.match((await c.call('aconex_set_up_all_projects')).error, /already linked to one/);
    assert.deepEqual((await many.call('aconex_status')).projects, ['Tower & Park', 'Bridge']);
  });
  await test('all projects: one failing does not stop the rest, and the first load downloads nothing', async () => {
    const files = m.files;
    const r = await finishAll({ new_files: { include: ['documents'], document_types: ['Report', 'Not used here'] } });
    assert.equal(r.checked, 1, JSON.stringify(r));
    assert.equal(r.failed, 1);
    assert.equal(r.projects.find((p) => p.state === 'failed').name, 'Bridge');
    assert(r.projects[0].firstLoad);
    assert.equal(m.files, files);
    assert.deepEqual(fs.readdirSync(path.join(everything, '25025 Tower')).sort(), ['aconex-project.json', 'acx-data']);
    assert(fs.existsSync(path.join(everything, '25025 Tower', 'acx-data', 'mail', 'RFI_1.md')));
  });
  await test('all projects: what is new since the last report, and only new files are downloaded', async () => {
    const start = await many.call('aconex_whats_new');
    assert(start.projects.find((p) => p.project === 'Bridge').problem);
    const marked = await many.call('aconex_whats_new', { reported_up_to: start.upTo });
    assert.deepEqual(marked.recorded, ['Tower & Park']);
    assert.match((await many.call('aconex_whats_new', { reported_up_to: '2099-01-01T00:00:00.000Z' })).error, /upTo value/);
    assert.deepEqual((await many.call('aconex_whats_new')).nothingNew.map((p) => p.project), ['Tower & Park']);
    m.late = true; // Registered with an old date, but new to us.
    const files = m.files;
    const want = { include: ['documents'], document_types: ['Report'] };
    const r = await finishAll({ new_files: want });
    assert.equal(r.projects[0].filesDownloaded, 1, JSON.stringify(r));
    assert.equal(m.files, files + 1);
    assert(fs.existsSync(path.join(everything, '25025 Tower', 'acx-data', 'docs', 'E-1 [A].pdf')));
    const news = (await many.call('aconex_whats_new')).projects.find((p) => p.project === 'Tower & Park');
    assert.equal(news.newDocuments.revisions, 1);
    assert.equal(news.newDocuments.current[0].number, 'E-1');
    assert.equal(news.newMail, undefined);
    assert.equal((await many.call('aconex_whats_new', { project: 'tower' })).newDocuments.revisions, 1); // Still there until it is marked as reported.
    await finishAll({ new_files: want });
    assert.equal(m.files, files + 1);
    m.late = false;
  });
  await test('all projects: search and waiting on me cover every project, and a renamed folder is found', async () => {
    fs.renameSync(path.join(everything, '25025 Tower'), path.join(everything, 'Renamed'));
    assert.deepEqual((await many.call('aconex_search_library', { words: 'energy report' })).projects.map((p) => [p.project, p.found]), [['Tower & Park', 1]]);
    assert.equal((await many.call('aconex_read_mail', { project: 'Tower', mail_id: '10' })).mailNo, 'RFI/1');
    const w = await many.call('aconex_waiting_on_me');
    assert.deepEqual([w.projects.length, w.projects[0].items.length, w.projects[0].more], [1, 25, 3]);
    many.stop();
  });
  await test('waiting on me: all pages, sorted by due date, and counts by project', async () => {
    const r = await c.call('aconex_waiting_on_me');
    assert.equal(r.items.length, 28);
    assert.equal(r.note, undefined);
    assert.deepEqual(r.counts, { 'Mail response overdue': 27, 'Document review waiting for me': 1 });
    assert.equal(r.items[0].number, 'WF-2');
    assert.equal(r.items[1].mailId, '10');
    assert.match(r.next, /aconex_search_workflows.*aconex_download_workflow_files/);
    const all = await c.call('aconex_waiting_on_me', { all_projects: true });
    assert.deepEqual(all.projects.map((p) => p.project), ['Tower & Park']);
  });
  await test('workflows: read only, searched by status, organization and number, files saved per workflow', async () => {
    const posts = m.posts.length;
    const s = await c.call('aconex_search_workflows', { status: 'current', organization: 'assigned_to_us', updated_after: '2026-12-01', page_size: 25 });
    assert.equal(m.wf.pathname, '/api/projects/1/workflows/current/assigned-to/us');
    assert.equal(m.wf.searchParams.get('updated_after'), '2026-12-01T00:00:00Z');
    assert.equal(m.wf.searchParams.get('page_size'), '25');
    assert.equal(s.total, 3);
    const w = s.workflows[0];
    assert.equal(w.number, 'WF-000031');
    assert.equal(w.stepStatus, 'Overdue');
    assert.equal(w.daysLate, 3);
    assert.deepEqual(w.assignees, ['Tim Jones (Builder Co)']);
    assert.equal(w.initiator, 'Ann Lee (Tower Co)');
    assert.deepEqual(w.document, { number: 'D-1', revision: 'B', title: 'Door & frame', version: '1', trackingId: '5', fileName: 'D-1.pdf', fileSize: 27 });
    assert.equal(w.originalDue, undefined);
    assert.deepEqual((await c.call('aconex_search_workflows', { overdue_only: true })).overdue.map((x) => x.workflowId), ['9001']);
    assert.match((await c.call('aconex_search_workflows', { workflow_numbers: ['WF-1'], status: 'current' })).error, /cannot be combined/);
    assert.match((await c.call('aconex_search_workflows', { workflow_numbers: ['WF 1'] })).error, /not in the right format/);
    assert.match((await c.call('aconex_search_workflows', { updated_after: '2026-02-31' })).error, /not a real date/);
    // Downloads: the document once although it is at two steps, the review notes, and plain reasons for what could not be saved.
    const r = await c.call('aconex_download_workflow_files', { workflow_numbers: ['WF-000031', 'WF-000032', 'WF-000099'] });
    assert.equal(m.wf.searchParams.get('workflow_number'), 'WF-000031,WF-000032,WF-000099');
    assert.equal(r.downloaded.length, 2);
    assert(fs.existsSync(path.join(dl, 'workflows', 'WF-000031', 'review-notes.pdf')));
    assert(r.downloaded.some((d) => /D-1/.test(d.id)));
    assert.equal(r.failed.length, 2);
    assert.match(r.failed.find((f) => f.document === 'X-9').reason, /Not found in the document register/);
    assert.match(r.failed.find((f) => f.reviewFiles).reason, /only the workflow's reviewers/);
    assert.deepEqual(r.notFound, ['WF-000099']);
    const files = m.files;
    const again = await c.call('aconex_download_workflow_files', { workflow_numbers: ['WF-000031'] });
    assert.equal(m.files, files);
    assert(again.downloaded.every((d) => d.alreadyInLibrary));
    // Nothing was sent to Aconex but reads.
    assert.equal(m.posts.length, posts);
    assert(m.log.filter((l) => l.path.includes('/workflows')).every((l) => l.method === 'GET'));
  });
  await test('thread: who replies to whom', async () => {
    const r = await c.call('aconex_read_thread', { mail_id: '10' });
    assert.equal(r.count, 3);
    const by = Object.fromEntries(r.mail.map((x) => [x.mailId, x]));
    assert.equal(by[11].forwards, by[10].mailNo);
    assert.equal(by[12].repliesTo, 'RFI-2');
    assert.equal(by[10].repliesTo, undefined);
    assert.match(r.note, /could not be read/); // Mail 12 is not available in the mock.
  });
  await test('directory: finds user IDs, needs a filter', async () => {
    assert.equal((await c.call('aconex_search_directory', { last_name: 'Jones' })).people[0].userId, '501');
    assert.equal(m.log.at(-1).q.get('family_name'), 'Jones');
    assert.match((await c.call('aconex_search_directory')).error, /Give a name/);
    assert.equal((await c.call('aconex_read_mail', { mail_id: '10' })).from.userId, '501');
  });
  await test('draft options: types first, then required fields and values', async () => {
    assert.deepEqual((await c.call('aconex_draft_options', { reply_to_mail_id: '10' })).mailTypes, ['Request For Information', 'RFI Response', 'Sample']);
    assert(m.log.at(-1).path.endsWith('/mail/10/schema/reply'));
    const r = await c.call('aconex_draft_options', { mail_type: 'request for information' });
    assert.equal(r.responseRequired.required, true);
    assert.equal(r.responseDateRequired, true);
    assert.deepEqual(r.attributes[0].options, ['Cladding & Roof']);
    const s = await c.call('aconex_draft_options', { mail_type: 'Sample' });
    assert.equal(s.responseRequired.required, false);
    assert.deepEqual(s.formFields[0].options, ['Glazing']);
  });
  await test('draft: reply saved in the thread, escaped, never sent', async () => {
    const r = await c.call('aconex_save_draft', { reply_to_mail_id: '10', mail_type: 'RFI Response', subject: 'Re: A & B', body: 'Hi Tim,\n\nU < 2.0 & SHGC\nok</MailBody>\u0007', to: ['501'], attributes: [{ number: 1, values: ['cladding & roof'] }] });
    assert.equal(r.savedAsDraft, true, JSON.stringify(r));
    assert.equal(r.stillToFillIn, undefined);
    const p = m.posts.at(-1);
    assert.equal(p.path, '/api/projects/1/mail/10/reply');
    assert.equal(p.q.get('is_draft'), 'true');
    const b = /^multipart\/mixed; boundary="(.+)"$/.exec(p.type)[1];
    assert(p.body.startsWith(`--${b}\r\nContent-Type: application/vnd.aconex.mail.v3+xml\r\n\r\n<Mail><Attribute1>Cladding &amp; Roof</Attribute1>`), p.body);
    assert(p.body.endsWith(`</Mail>\r\n--${b}--\r\n`));
    assert(p.body.includes('<MailBody>&lt;p&gt;Hi Tim,&lt;/p&gt;&lt;p&gt;U &amp;lt; 2.0 &amp;amp; SHGC&lt;br/&gt;ok&amp;lt;/MailBody&amp;gt;&lt;/p&gt;</MailBody>'), p.body);
    assert(p.body.includes('<MailSubject>Re: A &amp; B</MailSubject><MailTypeId>8</MailTypeId>'));
    assert(p.body.includes('<ToUserId>501</ToUserId>'));
  });
  await test('draft: replacing one keeps its thread, and only drafts made here can be replaced', async () => {
    await c.call('aconex_save_draft', { draft_id: '900', mail_type: 'RFI Response', subject: 'v2', body: 'Shorter', to: ['501'] });
    assert.equal(m.posts.at(-1).path, '/api/projects/1/mail/10/reply');
    assert(m.posts.at(-1).body.includes('<ExistingMailId>900</ExistingMailId>'));
    assert.equal(JSON.parse(fs.readFileSync(path.join(proj, 'aconex-project.json'), 'utf8')).drafts.length, 1);
    const n = m.posts.length;
    assert.match((await c.call('aconex_save_draft', { draft_id: '901', mail_type: 'RFI Response', subject: 'x', body: 'x' })).error, /not made from this project folder/);
    assert.match((await c.call('aconex_save_draft', { reply_to_mail_id: '10', forward_mail_id: '10', mail_type: 'RFI Response', subject: 'x', body: 'x' })).error, /only one/);
    assert.equal(m.posts.length, n);
  });
  await test('draft: new mail and forward, gaps listed, wrong values explained', async () => {
    const r = await c.call('aconex_save_draft', { mail_type: 'Request For Information', subject: 'New', body: 'Text' });
    assert.deepEqual(r.stillToFillIn, ['Attribute1 label', 'Response required', 'Response date', 'To']);
    assert.equal(m.posts.at(-1).path, '/api/projects/1/mail');
    await c.call('aconex_save_draft', { forward_mail_id: '10', mail_type: 'Sample', subject: 'Fwd', body: 'Text', to: ['501'], response_required: 'Respond by', response_date: '2099-01-31', form_fields: [{ id: 'Disc_singleSelect', values: ['glazing'] }] });
    assert.equal(m.posts.at(-1).path, '/api/projects/1/mail/10/forward');
    assert(m.posts.at(-1).body.includes('<MailFormFields><MailFormField identifier="Disc_singleSelect">Glazing</MailFormField></MailFormFields>'));
    assert(m.posts.at(-1).body.includes(`<ResponseRequiredDate>${new Date('2099-01-31T17:00:00').toISOString()}</ResponseRequiredDate>`));
    const n = m.posts.length;
    const bad = async (o) => (await c.call('aconex_save_draft', { mail_type: 'Sample', subject: 'x', body: 'x', ...o })).error;
    assert.match(await bad({ mail_type: 'Memo' }), /Choose from: Request For Information/);
    assert.match(await bad({ response_date: '2020-01-01' }), /future/);
    assert.match(await bad({ form_fields: [{ id: 'Disc_singleSelect', values: ['Roof'] }] }), /Choose from: Glazing/);
    assert.match(await bad({ attributes: [{ number: 2, values: ['x'] }] }), /does not use attribute 2/);
    assert.equal(m.posts.length, n);
  });
  await test('draft: says so clearly if Aconex does not confirm a draft', async () => {
    const d = { mail_type: 'RFI Response', subject: 'x', body: 'x' };
    m.draftStatus = 'Sent';
    const n = m.posts.length;
    assert.match((await c.call('aconex_save_draft', d)).error, /did not confirm.*check both Drafts and Sent/);
    assert.equal(m.posts.length, n + 1);
    m.draftStatus = 'Drafted';
    m.draftError = 'NO_RECIPIENTS';
    assert.match((await c.call('aconex_save_draft', d)).error, /NO_RECIPIENTS.*still empty: Attribute1 label, To/);
    m.draftError = '';
  });
  await test('bad input is refused before reaching Aconex', async () => {
    const n = m.log.length;
    assert.match((await c.call('aconex_search_mail', { project_id: '2' })).error, /Unknown input/);
    assert.match((await c.call('aconex_search_mail', { from_date: '2026-02-31' })).error, /not a real date/);
    assert.equal(m.log.length, n);
  });
  await test('retries when Aconex is throttling', async () => {
    m.throttle = 1;
    assert.equal((await c.call('aconex_list_projects')).count, 2);
  });
  await test('renews a rejected access token', async () => {
    m.access = 'revoked';
    assert.equal((await c.call('aconex_list_projects')).count, 2);
  });
  await test('two Claude sessions renewing at once do not break the sign-in', async () => {
    const d = client(env);
    await d.call('aconex_status');
    m.access = 'revoked';
    const before = m.refreshes;
    const r = await Promise.all([c.call('aconex_list_projects'), d.call('aconex_list_projects')]);
    assert(r.every((x) => x.count === 2), JSON.stringify(r));
    assert.equal(m.refreshes - before, 1);
    d.stop();
  });
  await test('expired sign-in asks the user to sign in again', async () => {
    m.access = 'revoked';
    m.expired = true;
    assert.match((await c.call('aconex_list_projects')).error, /expired.*Sign-in required/);
    assert.equal((await c.call('aconex_status')).signedIn, false);
  });
  await test('library: sign-in running out stops the job and keeps what was collected', async () => {
    fs.rmSync(lib('mail/RFI_1.md'));
    const r = await c.call('aconex_update_library');
    assert.match(r.error, /aconex_sign_in/);
    assert.equal(catalogue().length, 7);
  });
  await test('User-Bound client: secret entered on local page, checked, encrypted, renewed', async () => {
    const ue = { ...env, ACONEX_CLIENT_ID: '' }; // Generic plugin: details come from the setup page.
    const x = client(ue);
    assert.match((await x.call('aconex_list_projects')).error, /Sign-in required/);
    const w = await x.call('aconex_sign_in');
    assert.equal(w.waiting, true);
    const post = (url, o) => fetch(url, { method: 'POST', body: new URLSearchParams({ client_id: 'ub', client_type: 'user-bound', ...o }) });
    const mixed = await post(w.link, { client_id: 'idcscs-00000000', secret: 'x' });
    assert.match(await mixed.text(), /client secret, not a Client ID/);
    assert.match(await (await fetch(w.link)).text(), /type="password"/);
    assert.equal((await post(new URL('/guess', w.link), { secret: 'good-secret-value' })).status, 404);
    const bad = await post(w.link, { secret: 'wrong' });
    assert.equal(bad.status, 400);
    assert.match(await bad.text(), /invalid_client/);
    assert.equal((await x.call('aconex_status')).signedIn, false);
    assert.equal((await post(w.link, { secret: ' good-secret-value ', user_id: '5', user_site: 'https://au1.aconex.com/' })).status, 200);
    assert.equal(m.cc.get('user_site'), 'https://au1.aconex.com');
    const st = await x.call('aconex_status');
    assert.equal(st.signedIn, true);
    assert.equal(st.signInValidUntil, undefined);
    assert(!JSON.stringify(st).includes('good-secret'));
    if (process.platform === 'win32') assert(!fs.readFileSync(path.join(state, 'session.json'), 'utf8').includes('good-secret'));
    assert.equal((await x.call('aconex_list_projects')).count, 2);
    m.access = 'revoked';
    const y = client(ue); // A later session renews from the saved secret.
    assert.equal((await y.call('aconex_list_projects')).count, 2);
    assert.equal(m.cc.get('user_id'), '5');
    x.stop(); y.stop();
  });
  await test('generic setup: change to an Installed Application client, then sign in', async () => {
    m.expired = false;
    const ge = { ...env, ACONEX_CLIENT_ID: '' };
    const x = client(ge);
    const w = await x.call('aconex_sign_in', { change_connection: true });
    const r = await fetch(w.link, { method: 'POST', body: new URLSearchParams({ client_id: 'cid', client_type: 'installed' }) });
    const next = new URL((await r.text()).match(/href="([^"]+)"/)[1].replace(/&#38;/g, '&'));
    assert.equal(next.pathname, '/auth/authorize');
    assert.equal(next.searchParams.get('client_id'), 'cid');
    const st = await x.call('aconex_status');
    assert.equal(st.signInWaiting, true);
    assert.match(st.connectionType, /User-Bound/); // Old connection is kept until the new one works.
    m.challenge = next.searchParams.get('code_challenge');
    assert.equal((await fetch(`${next.searchParams.get('redirect_uri')}?code=thecode&state=${next.searchParams.get('state')}`)).status, 200);
    const y = client(ge);
    assert.equal((await y.call('aconex_status')).connectionType, 'Personal sign-in');
    assert.equal((await y.call('aconex_list_projects')).count, 2);
    x.stop(); y.stop();
  });
  await test('Client ID: asked for on first use, never in the plugin, encrypted on Windows, older plain files upgraded', async () => {
    assert(!('clientId' in JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'aconex', 'config.json'), 'utf8'))));
    const file = path.join(state, 'connection.json');
    const readable = (f) => /"cid"/.test(fs.readFileSync(f, 'utf8'));
    const windows = process.platform === 'win32';
    assert.equal(readable(file), !windows);
    fs.writeFileSync(file, '{"clientId":"cid","clientType":"installed"}');
    const x = client({ ...env, ACONEX_CLIENT_ID: '' });
    assert.equal((await x.call('aconex_status')).signedIn, true);
    if (windows) assert(!readable(file));
    assert.equal((await x.call('aconex_list_projects')).count, 2);
    x.stop();
    const fresh = client({ ...env, ACONEX_CLIENT_ID: '', ACONEX_STATE_DIR: path.join(tmp, 'new person') });
    assert.equal((await fresh.call('aconex_status')).setUp, false);
    const w = await fresh.call('aconex_sign_in');
    assert.match(await (await fetch(w.link)).text(), /name="client_id" value=""/);
    fresh.stop();
  });
  await test('the only writes were drafts, and nothing was ever sent', async () => {
    assert(m.posts.length >= 5);
    assert(m.posts.every((p) => p.q.get('is_draft') === 'true'));
    assert(m.log.every((l) => l.method === 'GET' || l.method === 'POST'));
  });

  c.stop();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`${passed} passed`);
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
