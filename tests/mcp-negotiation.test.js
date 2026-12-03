const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { dirname } = require('node:path');
const { runInNewContext } = require('node:vm');

const serverFile = require.resolve('../mcp-server/server.js');
const source = readFileSync(serverFile, 'utf8');
const serverRequire = createRequire(serverFile);

async function initialize(protocolVersion) {
  const request = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion, capabilities: {}, clientInfo: { name: 'regression', version: '1' } },
  };
  let onLine;
  let output = '';
  const readline = { createInterface: () => ({ on: (event, listener) => {
    assert.equal(event, 'line');
    onLine = listener;
  } }) };
  runInNewContext(source, {
    __dirname: dirname(serverFile),
    require: (id) => id === 'node:readline' ? readline : serverRequire(id),
    process: { stdin: {}, stdout: { write: (line) => { output += line; } } },
  });
  await onLine(JSON.stringify(request));
  const response = JSON.parse(output);
  assert.equal(response.id, request.id);
  return response;
}

test('R3 negotiates the course protocol when the requested version is unsupported', async () => {
  assert.equal((await initialize('2025-11-25')).result.protocolVersion, '2025-11-25');
  assert.equal((await initialize('2099-01-01')).result.protocolVersion, '2025-11-25');
});

test('R3 rejects missing and invalid protocol versions as invalid params', async () => {
  for (const version of [undefined, 123, '', 'not-a-version']) {
    assert.equal((await initialize(version)).error?.code, -32602, String(version));
  }
});
