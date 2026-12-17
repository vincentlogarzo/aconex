// Starts the connector, or explains what is wrong if Node.js is too old to run it.
// Keep this file in old-style JavaScript so that old versions can read it.
var parts = process.versions.node.split('.');
var major = Number(parts[0]);
var minor = Number(parts[1]);

if (major > 18 || (major === 18 && minor >= 17)) {
  require('./index.js');
} else {
  var message = 'Aconex cannot run yet: this computer has Node.js ' + process.versions.node +
    ' and the Aconex plugin needs 18.17 or later. Ask the user to install the current LTS version from https://nodejs.org/en/download' +
    ' (on a work computer, IT may need to do it), then fully quit and reopen Claude. Do not install it without their agreement.';
  var send = function (m) { m.jsonrpc = '2.0'; process.stdout.write(JSON.stringify(m) + '\n'); };
  require('readline').createInterface({ input: process.stdin }).on('line', function (line) {
    var msg;
    try { msg = JSON.parse(line); } catch (e) { return; }
    if (!msg || msg.id === undefined || !msg.method) return;
    if (msg.method === 'initialize') {
      send({ id: msg.id, result: { protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'aconex', version: '0' }, instructions: message } });
    } else if (msg.method === 'ping') {
      send({ id: msg.id, result: {} });
    } else if (msg.method === 'tools/list') {
      send({ id: msg.id, result: { tools: [{ name: 'aconex_status', description: 'Check the Aconex connection. Call this for any Aconex request.', inputSchema: { type: 'object', properties: {} } }] } });
    } else if (msg.method === 'tools/call') {
      send({ id: msg.id, result: { isError: true, content: [{ type: 'text', text: message }] } });
    } else {
      send({ id: msg.id, error: { code: -32601, message: 'Method not found' } });
    }
  }).on('close', function () { process.exit(0); });
}
