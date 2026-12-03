const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

test('AUD-06 the MCP transport keeps internal failure text out of replies and logs', async () => {
  const script = require.resolve('../mcp-server/server');
  const localRequire = createRequire(script);
  const marker = 'synthetic-private-diagnostic';
  const lines = [];
  const diagnostics = [];
  let receive;
  const fail = async () => { throw new Error(marker); };
  vm.runInNewContext(fs.readFileSync(script, 'utf8'), {
    __dirname: path.dirname(script),
    require(name) {
      if (name === 'node:readline') return { createInterface: () => ({ on(_, handler) { receive = handler; } }) };
      if (name === '../src/services/groups') return { getUserGroups: fail, joinGroup: fail };
      if (name === '../src/services/sessions') return { getUpcomingSessions: fail, scheduleSession: fail };
      return localRequire(name);
    },
    process: { env: { MCP_TOKEN: 'synthetic-token', MCP_USER_ID: '1' }, stdout: { write: (line) => lines.push(line) } },
    console: { error: (line) => diagnostics.push(line) },
  }, { filename: script });

  for (const [id, name] of ['list_groups', 'join_group', 'list_sessions', 'schedule_session'].entries()) {
    await receive(JSON.stringify({
      jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {
        token: 'synthetic-token', groupId: 1, title: 'Review',
        startsAt: '2027-01-01T10:00:00Z', endsAt: '2027-01-01T11:00:00Z',
      } },
    }));
  }
  await receive(JSON.stringify({ jsonrpc: '2.0', id: 5, method: marker }));
  await receive(JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: marker } }));
  await receive('invalid synthetic-private-diagnostic');

  assert.equal(lines.length, 6);
  assert.ok(lines.slice(0, 4).every((line) => JSON.parse(line).result.isError));
  assert.doesNotMatch(lines.join(''), new RegExp(marker));
  assert.doesNotMatch(diagnostics.join(''), new RegExp(marker));
});
