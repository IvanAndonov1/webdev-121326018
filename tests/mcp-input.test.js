const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { dirname } = require('node:path');
const { createRequire } = require('node:module');
const { runInNewContext } = require('node:vm');
const { ForbiddenError } = require('../src/errors');

const script = require.resolve('../mcp-server/server');
const localRequire = createRequire(script);

function server(env) {
  const calls = [];
  const replies = [];
  let receive;
  const service = (name) => async (user, ...args) => {
    calls.push([name, user, ...args]);
    if (name === 'scheduleSession' && user !== 2) throw new ForbiddenError('Only owners can schedule.');
    return { user };
  };
  runInNewContext(readFileSync(script, 'utf8'), {
    __dirname: dirname(script),
    require(name) {
      if (name === 'node:readline') return { createInterface: () => ({ on(_, handler) { receive = handler; } }) };
      if (name === '../src/services/groups') return { getUserGroups: service('getUserGroups'), joinGroup: service('joinGroup') };
      if (name === '../src/services/sessions') return {
        getUpcomingSessions: service('getUpcomingSessions'),
        scheduleSession: service('scheduleSession'),
      };
      return localRequire(name);
    },
    process: { env, stdout: { write: (line) => replies.push(JSON.parse(line)) } },
    console: { error() {} },
  });
  async function send(method, params) {
    const id = replies.length + 1;
    await receive(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    return replies.find((reply) => reply.id === id);
  }
  return { calls, send, call: (name, args) => send('tools/call', { name, arguments: args }) };
}

const interval = { title: 'Review', startsAt: '2027-01-01T10:00:00Z', endsAt: '2027-01-01T11:00:00Z' };

test('R5 invalid group IDs are rejected at the MCP boundary before services', async () => {
  const mcp = server({ MCP_TOKENS: 'fixture-one:1' });
  for (const name of ['join_group', 'list_sessions', 'schedule_session']) {
    for (const groupId of ['1', 1.5, 0, -1, undefined, null, Number.MAX_SAFE_INTEGER + 1]) {
      const reply = await mcp.call(name, { token: 'fixture-one', groupId, ...interval });
      assert.equal(reply?.error?.code, -32602, name + ': ' + groupId);
    }
  }
  assert.deepEqual(mcp.calls, []);
});

test('R5 malformed MCP envelopes and fields return safe invalid params errors', async () => {
  const mcp = server({ MCP_TOKENS: 'fixture-one:1' });
  const marker = 'fixture-private-marker';
  const invalid = [
    () => mcp.send('tools/call', null),
    () => mcp.call('list_groups', null),
    () => mcp.call('count_lectures', []),
    () => mcp.call('find_lecture', { number: marker }),
    () => mcp.call('join_group', { token: 1, groupId: 1 }),
    () => mcp.call('schedule_session', { token: 'fixture-one', groupId: 1, ...interval, title: undefined }),
    () => mcp.call('schedule_session', { token: 'fixture-one', groupId: 1, ...interval, title: 'x'.repeat(161) }),
    () => mcp.call('schedule_session', { token: 'fixture-one', groupId: 1, ...interval, startsAt: 123 }),
    () => mcp.call('schedule_session', { token: 'fixture-one', groupId: 1, ...interval, location: null }),
  ];
  for (const sendInvalid of invalid) {
    const reply = await sendInvalid();
    assert.equal(reply?.error?.code, -32602);
    assert.ok(!JSON.stringify(reply).includes(marker));
  }
  assert.deepEqual(mcp.calls, []);
});

test('trusted stdio identity is bound to the process and keeps credentials out of calls', async () => {
  const mcp = server({ MCP_STDIO_USER_ID: '2', MCP_TOKENS: 'fixture-one:1' });
  const tools = (await mcp.send('tools/list')).result.tools.slice(2);
  assert.equal(tools.length, 4);
  assert.ok(tools.every(({ inputSchema }) => !Object.hasOwn(inputSchema.properties, 'token')));
  for (const [name, args] of [
    ['list_groups', undefined],
    ['join_group', { groupId: 1 }],
    ['list_sessions', { groupId: 1 }],
    ['schedule_session', { groupId: 1, ...interval }],
  ]) {
    const reply = await mcp.call(name, args);
    assert.equal(reply.result.isError, false);
    assert.deepEqual(JSON.parse(reply.result.content[0].text), { user: 2 });
  }
  assert.equal(mcp.calls.length, 4);
  const denied = await mcp.call('list_groups', { token: 'fixture-one', userId: 1 });
  assert.equal(denied.error?.code, -32602);
  assert.doesNotMatch(JSON.stringify(denied), /fixture-one/);
  assert.equal(mcp.calls.length, 4);
});

test('legacy token maps preserve multiple identities and caller arguments cannot elevate privileges', async () => {
  const mcp = server({ MCP_TOKENS: 'fixture-one:1,fixture-two:2' });
  for (const [token, user] of [['fixture-one', 1], ['fixture-two', 2]]) {
    const reply = await mcp.call('list_groups', { token, userId: 99 });
    assert.deepEqual(JSON.parse(reply.result.content[0].text), { user });
  }
  const denied = await mcp.call('schedule_session', {
    token: 'fixture-one', userId: 2, groupId: 1, ...interval,
  });
  assert.equal(denied.result.isError, true);
  assert.match(denied.result.content[0].text, /Only owners/);

  for (const env of [{}, { MCP_STDIO_USER_ID: 'invalid', MCP_TOKENS: 'fixture-one:1' }]) {
    const rejected = server(env);
    const reply = await rejected.call('list_groups', { token: 'fixture-one' });
    assert.equal(reply.result.isError, true);
    assert.deepEqual(rejected.calls, []);
  }
});
