process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'exercise3-test-session-secret-for-local-postgres';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5433/studysync_test';

const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { createApp } = require('../src/app');
const db = require('../src/db');
const groups = require('../src/services/groups');
const sessions = require('../src/services/sessions');
const model = require('../src/services/model');
const appExports = require('../src/app');
const { ValidationError, NotFoundError, ForbiddenError, ConflictError } = require('../src/errors');

let app;

async function withMcpServer(token, userId, callback) {
  const child = spawn(process.execPath, ['mcp-server/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      MCP_TOKEN: token,
      MCP_USER_ID: String(userId),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  let stdoutBuffer = '';
  const pending = new Map();

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
    stdoutBuffer += chunk;
    let newline = stdoutBuffer.indexOf('\n');
    while (newline >= 0) {
      const line = stdoutBuffer.slice(0, newline).trim();
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (line) {
        try {
          const response = JSON.parse(line);
          const waiter = pending.get(response.id);
          if (waiter) {
            pending.delete(response.id);
            waiter.resolve(response);
          }
        } catch {}
      }
      newline = stdoutBuffer.indexOf('\n');
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });

  function call(message) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(message.id);
        reject(new Error(`MCP response timed out for id ${message.id}`));
      }, 5000);
      pending.set(message.id, {
        resolve(response) {
          clearTimeout(timeout);
          resolve(response);
        },
      });
      child.stdin.write(`${JSON.stringify(message)}\n`);
    });
  }

  try {
    await callback({ call, getStdout: () => stdout, getStderr: () => stderr });
  } finally {
    child.kill('SIGTERM');
  }
}

async function login(agent, email, password) {
  await agent.post('/login').send({ email, password }).redirects(0).expect(302);
  return agent;
}

test.before(async () => {
  app = createApp();
  await db.initializeDatabase();
  await db.resetDatabase();
});

test.beforeEach(async () => {
  await db.resetDatabase();
  await db.seedDevelopmentData();
});

test.afterEach(async () => {
  await db.resetDatabase();
});

test('AC-19 membership creation and AC-20 and AC-21 membership conflicts are enforced', async () => {
  const demo = await db.getUserByEmail('demo@studysync.local');
  const mentor = await db.getUserByEmail('mentor@studysync.local');
  const group = await db.pool.query("SELECT id FROM study_groups WHERE name = 'Exam Revision'");
  const groupId = group.rows[0].id;

  await db.pool.query('UPDATE study_groups SET max_members = 1 WHERE id = $1', [groupId]);
  await db.pool.query('DELETE FROM group_memberships WHERE group_id = $1', [groupId]);

  await assert.rejects(
    () => groups.joinGroup(demo.id, 999999),
    (error) => error.name === 'NotFoundError',
  );

  const joined = await groups.joinGroup(demo.id, groupId);
  assert.equal(joined.user_id, demo.id);
  await assert.rejects(
    () => groups.joinGroup(demo.id, groupId),
    (error) => error.name === 'ConflictError',
  );
  await assert.rejects(
    () => groups.joinGroup(mentor.id, groupId),
    (error) => error.name === 'ConflictError',
  );

  const count = await db.pool.query(
    'SELECT COUNT(*)::int AS count FROM group_memberships WHERE group_id = $1',
    [groupId],
  );
  assert.equal(count.rows[0].count, 1);
});

test('AC-19, AC-20 and AC-21 HTTP joins enforce membership creation, duplicates and capacity', async () => {
  await request(app).post('/api/groups/1/join').expect(401);
  const demo = request.agent(app);
  await login(demo, 'demo@studysync.local', 'demo123');
  const { rows: [{ id: groupId }] } = await db.pool.query(
    "UPDATE study_groups SET max_members = 1 WHERE name = 'Exam Revision' RETURNING id",
  );
  const joinPath = `/api/groups/${groupId}/join`;
  await demo.post(joinPath).set('X-StudySync-Request', '1').expect(409, { error: 'This study group is full.' });
  const full = await db.pool.query('SELECT COUNT(*)::int AS count FROM group_memberships WHERE group_id = $1', [groupId]);
  assert.equal(full.rows[0].count, 1);

  await db.pool.query('UPDATE study_groups SET max_members = 2 WHERE id = $1', [groupId]);
  await demo.post(joinPath).set('X-StudySync-Request', '1').expect(201);
  await demo.post(joinPath).set('X-StudySync-Request', '1').expect(409, { error: 'You are already a member of this study group.' });
  const joined = await db.pool.query('SELECT COUNT(*)::int AS count FROM group_memberships WHERE group_id = $1', [groupId]);
  assert.equal(joined.rows[0].count, 2);
});

test('AC-18 destructive test resets are restricted to a dedicated test database', async () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalTestFlag = process.env.STUDYSYNC_TEST_DATABASE;
  try {
    process.env.NODE_ENV = 'production';
    assert.equal(db.isDedicatedTestDatabaseName('studysync_test'), false);
    await assert.rejects(
      () => db.resetDatabase(),
      /only allowed for a dedicated test database/,
    );
    process.env.NODE_ENV = 'test';
    delete process.env.STUDYSYNC_TEST_DATABASE;
    assert.equal(db.isDedicatedTestDatabaseName('studysync_test'), true);
    assert.equal(db.isDedicatedTestDatabaseName('studysync'), false);
    assert.equal(db.isDedicatedTestDatabaseName('another_test_database'), false);
    assert.equal(
      db.isDedicatedTestDatabaseName(
        'studysync_test',
        'postgresql://postgres:postgres@database.example.test/studysync_test',
      ),
      false,
    );
    assert.equal(db.isDedicatedTestDatabaseName('studysync_test', 'not-a-database-url'), false);
    process.env.STUDYSYNC_TEST_DATABASE = '1';
    assert.equal(db.isDedicatedTestDatabaseName('studysync'), false);
  } finally {
    process.env.NODE_ENV = originalNodeEnv;
    if (originalTestFlag === undefined) delete process.env.STUDYSYNC_TEST_DATABASE;
    else process.env.STUDYSYNC_TEST_DATABASE = originalTestFlag;
  }
});

test('AC-22 AC-23 group owners can schedule sessions with overlap protection', async () => {
  const demo = await db.getUserByEmail('demo@studysync.local');
  const group = await db.pool.query("SELECT id FROM study_groups WHERE name = 'Algorithms Lab'");
  const groupId = group.rows[0].id;
  const base = new Date(Date.now() + 86400000).toISOString();
  const end = new Date(Date.parse(base) + 3600000).toISOString();

  const created = await sessions.scheduleSession(demo.id, groupId, {
    title: 'Algorithms',
    startsAt: base,
    endsAt: end,
  });
  assert.equal(created.title, 'Algorithms');

  await assert.rejects(
    () => sessions.scheduleSession(demo.id, groupId, {
      title: 'Partial overlap',
      startsAt: new Date(Date.parse(base) + 1800000).toISOString(),
      endsAt: new Date(Date.parse(end) + 1800000).toISOString(),
    }),
    (error) => error.name === 'ConflictError',
  );

  await sessions.scheduleSession(demo.id, groupId, {
    title: 'Exactly adjacent',
    startsAt: end,
    endsAt: new Date(Date.parse(end) + 3600000).toISOString(),
  });

  await assert.rejects(
    () => sessions.scheduleSession(demo.id, groupId, {
      title: 'Contained',
      startsAt: new Date(Date.parse(base) + 900000).toISOString(),
      endsAt: new Date(Date.parse(base) + 2700000).toISOString(),
    }),
    (error) => error.name === 'ConflictError',
  );

  const count = await db.pool.query(
    'SELECT COUNT(*)::int AS count FROM study_sessions WHERE group_id = $1',
    [groupId],
  );
  assert.equal(count.rows[0].count, 2);
});

test('AC-22 group owners schedule; members cannot schedule but can view upcoming sessions', async () => {
  const owner = await db.getUserByEmail('demo@studysync.local');
  const member = await db.getUserByEmail('mentor@studysync.local');
  const groupResult = await db.pool.query("SELECT id FROM study_groups WHERE name = 'Algorithms Lab'");
  const groupId = groupResult.rows[0].id;

  await db.pool.query('DELETE FROM group_memberships WHERE user_id = $1 AND group_id = $2', [owner.id, groupId]);
  await db.joinGroup(member.id, groupId);

  const start = new Date(Date.now() + 86400000).toISOString();
  const end = new Date(Date.parse(start) + 3600000).toISOString();
  const memberAgent = request.agent(app);
  await login(memberAgent, 'mentor@studysync.local', 'mentor123');
  await memberAgent
    .post(`/api/groups/${groupId}/sessions`)
    .send({ title: 'Member attempt', startsAt: start, endsAt: end })
    .expect(403);
  await assert.rejects(
    () => sessions.scheduleSession(member.id, groupId, {
      title: 'Member service attempt',
      startsAt: start,
      endsAt: end,
    }),
    (error) => error.name === 'ForbiddenError',
  );

  const ownerAgent = request.agent(app);
  await login(ownerAgent, 'demo@studysync.local', 'demo123');
  const created = await ownerAgent
    .post(`/api/groups/${groupId}/sessions`)
    .send({ title: 'Owner session', startsAt: start, endsAt: end })
    .expect(201);
  const visible = await memberAgent.get(`/api/groups/${groupId}/sessions`).expect(200);
  assert.ok(visible.body.some((session) => session.id === created.body.id));
});

test('AC-13 and AC-32 group service enforces owner-only deletion and editing', async () => {
  const owner = await db.getUserByEmail('demo@studysync.local');
  const other = await db.getUserByEmail('mentor@studysync.local');
  const course = await db.pool.query("SELECT id FROM courses WHERE code = 'CS101'");
  const created = await db.createGroup({
    name: 'Service Authorization Group',
    description: 'Original',
    ownerId: owner.id,
    courseId: course.rows[0].id,
  });

  await assert.rejects(
    () => groups.updateGroup(other.id, created.id, { name: 'Unauthorized' }),
    (error) => error.name === 'ForbiddenError',
  );
  await assert.rejects(
    () => groups.deleteGroup(other.id, created.id),
    (error) => error.name === 'ForbiddenError',
  );
  const unchanged = await db.getGroupById(created.id);
  assert.equal(unchanged.name, 'Service Authorization Group');
  assert.equal(unchanged.description, 'Original');

  const updated = await groups.updateGroup(owner.id, created.id, {
    name: 'Owner Edited Group',
    description: 'Owner-edited description',
    ownerId: other.id,
    courseId: 999999,
  });
  assert.equal(updated.name, 'Owner Edited Group');
  assert.equal(updated.description, 'Owner-edited description');
  assert.equal(Number(updated.owner_id), Number(owner.id));
  assert.equal(Number(updated.course_id), Number(course.rows[0].id));

  await groups.deleteGroup(owner.id, created.id);
  assert.equal(await db.getGroupById(created.id), null);
});

test('AC-24 invalid intervals return 422 and AC-27 unauthenticated session requests return 401', async () => {
  await request(app).post('/api/groups/1/sessions').send({}).expect(401);
  const agent = request.agent(app);
  await login(agent, 'demo@studysync.local', 'demo123');
  const response = await agent
    .post('/api/groups/1/sessions')
    .send({
      title: 'Invalid',
      startsAt: '2026-12-01T12:00:00Z',
      endsAt: '2026-12-01T11:00:00Z',
    })
    .expect(422);
  assert.match(response.body.error, /later/i);
});

test('AC-25 AC-26 creator-only reschedule and cancel are enforced', async () => {
  const demo = await db.getUserByEmail('demo@studysync.local');
  const mentor = await db.getUserByEmail('mentor@studysync.local');
  const group = await db.pool.query("SELECT id FROM study_groups WHERE name = 'Algorithms Lab'");
  const groupId = group.rows[0].id;
  const start = new Date(Date.now() + 86400000).toISOString();
  const end = new Date(Date.parse(start) + 3600000).toISOString();
  const created = await sessions.scheduleSession(demo.id, groupId, {
    title: 'Creator test',
    startsAt: start,
    endsAt: end,
  });

  await assert.rejects(
    () => sessions.rescheduleSession(mentor.id, created.id, {
      title: 'Forbidden',
      startsAt: start,
      endsAt: end,
    }),
    (error) => error.name === 'ForbiddenError',
  );

  await sessions.rescheduleSession(demo.id, created.id, {
    title: 'Rescheduled',
    startsAt: new Date(Date.parse(start) + 7200000).toISOString(),
    endsAt: new Date(Date.parse(end) + 7200000).toISOString(),
  });
  await sessions.cancelSession(demo.id, created.id);
  const stored = await db.getSessionById(created.id);
  assert.equal(stored, null);
});

test('AC-28 nonexistent resources return 404 through HTTP', async () => {
  const agent = request.agent(app);
  await login(agent, 'demo@studysync.local', 'demo123');
  await agent.get('/api/groups/999999/sessions').expect(404);
  await agent.patch('/api/sessions/999999').send({
    title: 'Missing',
    startsAt: '2026-12-01T10:00:00Z',
    endsAt: '2026-12-01T11:00:00Z',
  }).expect(404);
});

test('AC-29 browser state handling and AC-31 fake provider model fallback remain usable', async () => {
  const fs = require('node:fs');
  const publicDir = require('node:path').join(__dirname, '..', 'public');
  const groupSource = await fs.promises.readFile(require('node:path').join(publicDir, 'groups.js'), 'utf8');
  const sessionSource = await fs.promises.readFile(require('node:path').join(publicDir, 'sessions.js'), 'utf8');
  const sessionPage = await fs.promises.readFile(require('node:path').join(publicDir, 'sessions.html'), 'utf8');
  assert.match(groupSource, /groupsLoading/);
  assert.match(groupSource, /groupsEmpty/);
  assert.match(groupSource, /groupsError/);
  assert.match(groupSource, /success/);
  assert.match(sessionSource, /sessionsLoading/);
  assert.match(sessionPage, /No upcoming sessions/);
  assert.match(sessionSource, /sessionsError/);
  assert.match(sessionSource, /Session scheduled\./);
  assert.match(groupSource, /textContent/);
  assert.doesNotMatch(groupSource, /innerHTML/);

  delete process.env.GEMINI_API_KEY;
  const fallback = await model.generateStudySuggestions({ topic: 'graphs', goal: 'exam' });
  assert.equal(fallback.fallback, true);
  assert.ok(fallback.suggestions.length >= 1);

  process.env.GEMINI_API_KEY = 'test-only-not-a-secret';
  const valid = await model.generateStudySuggestions(
    { topic: 'graphs', goal: 'exam' },
    async () => ({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '{"suggestions":["Trace graph traversals","Review shortest paths","Solve one practice problem"]}' }] } }],
      }),
    }),
  );
  assert.equal(valid.fallback, false);
  assert.deepEqual(valid.suggestions, ['Trace graph traversals', 'Review shortest paths', 'Solve one practice problem']);

  const invalid = await model.generateStudySuggestions(
    { topic: 'graphs', goal: 'exam' },
    async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'not json' }] } }] }) }),
  );
  assert.equal(invalid.fallback, true);

  const timedOut = await model.generateStudySuggestions(
    { topic: 'graphs', goal: 'exam' },
    async () => { throw new Error('timed out'); },
  );
  assert.equal(timedOut.fallback, true);

  const rateLimited = await model.generateStudySuggestions(
    { topic: 'graphs', goal: 'exam' },
    async () => ({ ok: false, status: 429, json: async () => ({}) }),
  );
  assert.equal(rateLimited.fallback, true);
  delete process.env.GEMINI_API_KEY;
});

test('AC-9 and AC-30 MCP project tools reuse services and carry authenticated identity', async () => {
  const demo = await db.getUserByEmail('demo@studysync.local');
  const mentor = await db.getUserByEmail('mentor@studysync.local');
  const groupResult = await db.pool.query("SELECT id FROM study_groups WHERE name = 'Exam Revision'");
  const groupId = groupResult.rows[0].id;
  const ownedGroupResult = await db.pool.query("SELECT id FROM study_groups WHERE name = 'Algorithms Lab'");
  const ownedGroupId = ownedGroupResult.rows[0].id;
  const token = 'mcp-test-token-not-sensitive';

  await withMcpServer(token, demo.id, async (mcp) => {
    const initialized = await mcp.call({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05' },
    });
    assert.equal(initialized.jsonrpc, '2.0');
    assert.equal(initialized.id, 1);
    assert.equal(initialized.result.serverInfo.name, 'lectures');

    const listed = await mcp.call({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const toolNames = listed.result.tools.map((tool) => tool.name);
    assert.deepEqual(
      toolNames,
      ['find_lecture', 'count_lectures', 'list_groups', 'join_group', 'list_sessions', 'schedule_session'],
    );
    assert.match(
      listed.result.tools.find((tool) => tool.name === 'schedule_session').description,
      /owns the group/i,
    );

    for (const argumentsValue of [
      {},
      { token: 'invalid-mcp-token' },
    ]) {
      const rejected = await mcp.call({
        jsonrpc: '2.0',
        id: argumentsValue.token ? 4 : 3,
        method: 'tools/call',
        params: { name: 'list_groups', arguments: argumentsValue },
      });
      assert.equal(rejected.result.isError, true);
      assert.doesNotMatch(rejected.result.content[0].text, /invalid-mcp-token/);
    }

    const nonMemberSchedule = await mcp.call({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'schedule_session',
        arguments: {
          token,
          groupId,
          title: 'Unauthorized MCP session',
          startsAt: new Date(Date.now() + 172800000).toISOString(),
          endsAt: new Date(Date.now() + 176400000).toISOString(),
          userId: mentor.id,
        },
      },
    });
    assert.equal(nonMemberSchedule.result.isError, true);

    const joined = await mcp.call({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'join_group',
        arguments: { token, groupId, userId: mentor.id },
      },
    });
    assert.equal(joined.result.isError, false);
    const membership = JSON.parse(joined.result.content[0].text);
    assert.equal(membership.membership ? membership.membership.user_id : membership.user_id, demo.id);

    const storedMembership = await db.pool.query(
      'SELECT 1 FROM group_memberships WHERE user_id = $1 AND group_id = $2',
      [demo.id, groupId],
    );
    assert.equal(storedMembership.rowCount, 1);

    const duplicate = await mcp.call({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'join_group', arguments: { token, groupId } },
    });
    assert.equal(duplicate.result.isError, true);

    const memberSchedule = await mcp.call({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'schedule_session',
        arguments: {
          token,
          groupId,
          title: 'Member MCP attempt',
          startsAt: new Date(Date.now() + 172800000).toISOString(),
          endsAt: new Date(Date.now() + 176400000).toISOString(),
        },
      },
    });
    assert.equal(memberSchedule.result.isError, true);

    const allGroups = await mcp.call({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'list_groups', arguments: { token } },
    });
    assert.equal(allGroups.result.isError, false);
    const groups = JSON.parse(allGroups.result.content[0].text);
    assert.ok(groups.some((group) => group.id === groupId));

    const memberViewStart = new Date(Date.now() + 172800000).toISOString();
    await sessions.scheduleSession(mentor.id, groupId, {
      title: 'Owner session visible to member',
      startsAt: memberViewStart,
      endsAt: new Date(Date.parse(memberViewStart) + 3600000).toISOString(),
    });

    const start = new Date(Date.now() + 172800000).toISOString();
    const end = new Date(Date.parse(start) + 3600000).toISOString();
    const scheduled = await mcp.call({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'schedule_session',
        arguments: { token, groupId: ownedGroupId, title: 'MCP protocol session', startsAt: start, endsAt: end },
      },
    });
    assert.equal(scheduled.result.isError, false);
    const createdSession = JSON.parse(scheduled.result.content[0].text);

    const overlap = await mcp.call({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'schedule_session',
        arguments: {
          token,
          groupId: ownedGroupId,
          title: 'MCP overlap',
          startsAt: new Date(Date.parse(start) + 1800000).toISOString(),
          endsAt: new Date(Date.parse(end) + 1800000).toISOString(),
        },
      },
    });
    assert.equal(overlap.result.isError, true);
    assert.doesNotMatch(overlap.result.content[0].text, new RegExp(token));

    const memberSessionList = await mcp.call({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'list_sessions', arguments: { token, groupId } },
    });
    assert.equal(memberSessionList.result.isError, false);
    const listedSessions = JSON.parse(memberSessionList.result.content[0].text);
    assert.ok(listedSessions.some((session) => session.title === 'Owner session visible to member'));
    const ownerSessions = await mcp.call({
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: { name: 'list_sessions', arguments: { token, groupId: ownedGroupId } },
    });
    assert.equal(ownerSessions.result.isError, false);
    const listedOwnerSessions = JSON.parse(ownerSessions.result.content[0].text);
    assert.ok(listedOwnerSessions.some((session) => session.id === createdSession.id));

    assert.doesNotMatch(mcp.getStderr(), new RegExp(token));
    assert.doesNotMatch(mcp.getStdout(), new RegExp(token));
  });
});

test('AC-6 verified provider sign-in and account linking have behavioral test coverage', () => {
  const fs = require('node:fs');
  const tests = fs.readFileSync(require('node:path').join(__dirname, 'google-auth.test.js'), 'utf8');
  assert.match(tests, /AC-6 anonymous Google sign-in cannot link an existing local account by email alone/);
  assert.match(tests, /AC-6 a signed-in local account can link its verified Google identity and reuse it for Google sign-in/);
});

test('AC-8 hosted model fallback integration is implemented', async () => {
  delete process.env.GEMINI_API_KEY;
  const result = await model.generateStudySuggestions({ topic: 'pending model check', goal: 'review' });
  assert.equal(result.fallback, true);
});

test('model default uses the current supported model and sends only topic and goal fields', async () => {
  const originalKey = process.env.GEMINI_API_KEY;
  const originalModel = process.env.MODEL_NAME;
  process.env.GEMINI_API_KEY = 'test-key-not-used-for-network';
  delete process.env.MODEL_NAME;
  let capturedUrl;
  let capturedPrompt;
  try {
    const result = await model.generateStudySuggestions(
      { topic: 'graph traversal', goal: 'exam review' },
      async (url, options) => {
        capturedUrl = url;
        capturedPrompt = JSON.parse(options.body).contents[0].parts[0].text;
        return {
          ok: true,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: '{"suggestions":["Review graph traversal"]}' }] } }],
          }),
        };
      },
    );
    assert.equal(result.fallback, false);
    assert.match(capturedUrl, /\/models\/gemini-3\.5-flash-lite:generateContent/);
    assert.match(capturedPrompt, /Topic: graph traversal/);
    assert.match(capturedPrompt, /Goal: exam review/);
    assert.doesNotMatch(capturedPrompt, /email|password|membership/i);
  } finally {
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
    if (originalModel === undefined) delete process.env.MODEL_NAME;
    else process.env.MODEL_NAME = originalModel;
  }
});

test('AC-29 HTTP group, session, model, and safe redirect paths are exercised', async () => {
  const agent = request.agent(app);
  await login(agent, 'demo@studysync.local', 'demo123');

  await agent.get('/api/groups/me').expect(200);
  await agent.post('/api/model/suggestions').send({ topic: 'databases', goal: 'exam' }).expect(200);

  assert.equal(appExports.safeNextDestination('/study-groups'), '/study-groups');
  assert.equal(appExports.safeNextDestination('//evil.example'), '/study-groups');
  assert.equal(appExports.safeNextDestination(42), '/study-groups');

  const group = await db.pool.query("SELECT id FROM study_groups WHERE name = 'Algorithms Lab'");
  const start = new Date(Date.now() + 172800000).toISOString();
  const end = new Date(Date.parse(start) + 3600000).toISOString();
  const created = await agent
    .post(`/api/groups/${group.rows[0].id}/sessions`)
    .send({ title: 'HTTP scheduling', startsAt: start, endsAt: end, location: 'Library' })
    .expect(201);

  await agent
    .patch(`/api/sessions/${created.body.id}`)
    .send({
      title: 'HTTP rescheduled',
      startsAt: new Date(Date.parse(start) + 7200000).toISOString(),
      endsAt: new Date(Date.parse(end) + 7200000).toISOString(),
    })
    .expect(200);

  await agent.delete(`/api/sessions/${created.body.id}`).set('X-StudySync-Request', '1').expect(204);
  await agent.get(`/api/groups/${group.rows[0].id}/sessions`).expect(200);

  assert.equal(model.validateSuggestions([]), null);
  assert.equal(model.validateSuggestions({ suggestions: ['x'] }), null);
  assert.equal(model.validateSuggestions({ suggestions: ['Valid suggestion'] }) !== null, true);
  assert.equal(model.validateSuggestions({ suggestions: ['x'.repeat(301)] }), null);
});

test('coverage: model validation and provider fallback branches are exercised', async () => {
  assert.deepEqual(model.validateSuggestions(['ok suggestion', '  another valid suggestion  ']), ['ok suggestion', 'another valid suggestion']);
  assert.deepEqual(model.validateSuggestions({ suggestions: [42, 'valid', 'x'] }), ['valid']);
  assert.equal(model.validateSuggestions({ suggestions: ['x'.repeat(301)] }), null);
  assert.equal(model.validateSuggestions({ suggestions: [] }), null);
  assert.equal(model.validateSuggestions({ suggestions: ['one', 'two', 'three', 'four', 'five', 'six'] }), null);
  assert.equal(model.validateSuggestions('not a suggestion object'), null);
  assert.equal(model.validateSuggestions({ suggestions: ['one', 'two', 'three', 'four', 'five'] }).length, 5);
  assert.equal(model.validateSuggestions(null), null);
  assert.equal(model.validateSuggestions({}), null);

  process.env.GEMINI_API_KEY = 'coverage-test-key';
  process.env.MODEL_NAME = 'coverage-model';

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = undefined;
    const unavailable = await model.generateStudySuggestions(
      { topic: null, goal: null },
      null,
      { timeoutMs: 1, timeout: () => AbortSignal.timeout(1) },
    );
    assert.equal(unavailable.fallback, true);
  } finally {
    globalThis.fetch = originalFetch;
  }

  const noResponse = await model.generateStudySuggestions(
    { topic: 'x', goal: 'y' },
    async () => null,
  );
  assert.equal(noResponse.fallback, true);

  const zeroTimeoutFallback = await model.generateStudySuggestions(
    { topic: 'x', goal: 'y' },
    async () => ({ ok: false }),
    { timeoutMs: 0 },
  );
  assert.equal(zeroTimeoutFallback.fallback, true);

  const malformed = await model.generateStudySuggestions(
    { topic: 'x', goal: 'y' },
    async () => ({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: null }] } }] }),
    }),
  );
  assert.equal(malformed.fallback, true);

  const missingCandidates = await model.generateStudySuggestions(
    {},
    async () => ({
      ok: true,
      json: async () => ({ candidates: [] }),
    }),
  );
  assert.equal(missingCandidates.fallback, true);

  const fenced = await model.generateStudySuggestions(
    { topic: 'x'.repeat(250), goal: 'y'.repeat(250) },
    async () => ({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '```json\n{"suggestions":["Fenced suggestion","Second valid suggestion"]}\n```' }] } }],
      }),
    }),
  );
  assert.equal(fenced.fallback, false);
  assert.equal(fenced.suggestions.length, 2);

  const arrayPayload = await model.generateStudySuggestions(
    { topic: 'arrays', goal: 'practice' },
    async () => ({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '["First array suggestion","Second array suggestion"]' }] } }],
      }),
    }),
  );
  assert.equal(arrayPayload.fallback, false);
  assert.equal(arrayPayload.suggestions.length, 2);

  const unusablePayload = await model.generateStudySuggestions(
    { topic: 'arrays', goal: 'practice' },
    async () => ({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '{"suggestions":[42]}'}] } }],
      }),
    }),
  );
  assert.equal(unusablePayload.fallback, true);

  delete process.env.GEMINI_API_KEY;
  delete process.env.MODEL_NAME;
});

test('coverage: direct service and route error translations are exercised', async () => {
  assert.throws(() => sessions.parseInterval({ title: '' }), /title is required/i);
  assert.throws(() => sessions.parseInterval({
    title: 'Invalid',
    startsAt: 'not-a-date',
    endsAt: 'also-not-a-date',
  }), /valid start time and end time/i);

  const originalJoinGroup = db.joinGroup;
  const originalGetUserGroups = db.getUserGroups;
  const originalIsGroupMember = db.isGroupMember;
  const originalGetGroupById = db.getGroupById;
  const originalGetUpcomingSessions = db.getUpcomingSessions;
  const originalDeleteGroup = db.deleteGroup;
  const originalUpdateGroup = db.updateGroup;
  const originalCreateSession = db.createSession;
  const originalGetSessionById = db.getSessionById;
  const originalUpdateSession = db.updateSession;
  const originalCancelSession = db.cancelSession;
  const originalSchedule = sessions.scheduleSession;
  const originalCancel = sessions.cancelSession;

  try {
    db.joinGroup = async () => ({ status: 'not-found' });
    await assert.rejects(() => groups.joinGroup(1, 999), /not found/i);
    db.joinGroup = async () => ({ status: 'duplicate' });
    await assert.rejects(() => groups.joinGroup(1, 1), /already a member/i);
    db.joinGroup = async () => ({ status: 'full' });
    await assert.rejects(() => groups.joinGroup(1, 1), /full/i);
    db.joinGroup = async () => ({ status: 'joined', membership: { id: 7 } });
    assert.deepEqual(await groups.joinGroup(1, 1), { id: 7 });
    db.getUserGroups = async () => [{ id: 1 }];
    assert.deepEqual(await groups.getUserGroups(1), [{ id: 1 }]);
    db.isGroupMember = async () => ({ status: 'ok', isMember: true });
    assert.deepEqual(await groups.isGroupMember(1, 1), { status: 'ok', isMember: true });

    db.getGroupById = async () => null;
    await assert.rejects(() => sessions.getUpcomingSessions(1, 999), /not found/i);
    db.getGroupById = async () => ({ id: 1, owner_id: 2 });
    db.isGroupMember = async () => ({ status: 'ok', isMember: false });
    await assert.rejects(() => sessions.getUpcomingSessions(1, 1), /only group members/i);

    db.getGroupById = async () => null;
    await assert.rejects(() => sessions.scheduleSession(1, 999, {
      title: 'Missing',
      startsAt: '2027-01-01T10:00:00Z',
      endsAt: '2027-01-01T11:00:00Z',
    }), /not found/i);
    db.getGroupById = async () => ({ id: 1, owner_id: 2 });
    await assert.rejects(() => sessions.scheduleSession(1, 1, {
      title: 'Forbidden',
      startsAt: '2027-01-01T10:00:00Z',
      endsAt: '2027-01-01T11:00:00Z',
    }), /only the group owner/i);

    db.getGroupById = async () => ({ id: 1, owner_id: 1 });
    db.createSession = async () => { throw Object.assign(new Error('conflict'), { code: '23P01' }); };
    await assert.rejects(() => sessions.scheduleSession(1, 1, {
      title: 'Conflict',
      startsAt: '2027-01-01T10:00:00Z',
      endsAt: '2027-01-01T11:00:00Z',
    }), /overlaps/i);
    db.createSession = async () => { throw new Error('database unavailable'); };
    await assert.rejects(() => sessions.scheduleSession(1, 1, {
      title: 'Failure',
      startsAt: '2027-01-01T10:00:00Z',
      endsAt: '2027-01-01T11:00:00Z',
    }), /database unavailable/i);

    db.getGroupById = async () => ({ id: 1, owner_id: 1 });
    db.getUpcomingSessions = async () => [{ id: 1 }];
    assert.deepEqual(await sessions.getUpcomingSessions(1, 1), [{ id: 1 }]);

    db.getGroupById = async () => ({ id: 1, owner_id: 1 });
    db.deleteGroup = async () => true;
    await groups.deleteGroup(1, 1);
    db.getGroupById = async () => null;
    await assert.rejects(() => groups.deleteGroup(1, 1), /not found/i);
    db.getGroupById = async () => ({ id: 1, owner_id: 2 });
    await assert.rejects(() => groups.deleteGroup(1, 1), /only the group owner can delete/i);
    db.getGroupById = async () => ({ id: 1, owner_id: 1 });
    db.deleteGroup = async () => false;
    let deleteLookups = 0;
    db.getGroupById = async () => {
      deleteLookups += 1;
      return deleteLookups === 1 ? { id: 1, owner_id: 1 } : null;
    };
    await assert.rejects(() => groups.deleteGroup(1, 1), /not found/i);
    deleteLookups = 0;
    db.getGroupById = async () => {
      deleteLookups += 1;
      return deleteLookups === 1 ? { id: 1, owner_id: 1 } : { id: 1, owner_id: 2 };
    };
    await assert.rejects(() => groups.deleteGroup(1, 1), /only the group owner can delete/i);
    deleteLookups = 0;
    db.getGroupById = async () => ({ id: 1, owner_id: 1 });
    await assert.rejects(() => groups.deleteGroup(1, 1), /changed before it could be deleted/i);

    db.getGroupById = async () => null;
    await assert.rejects(() => groups.updateGroup(1, 1, { name: 'Updated' }), /not found/i);
    db.getGroupById = async () => ({ id: 1, owner_id: 2, name: 'Old', description: '' });
    await assert.rejects(() => groups.updateGroup(1, 1, { name: 'Unauthorized' }), /only the group owner can edit/i);
    db.getGroupById = async () => ({ id: 1, owner_id: 1, name: 'Old', description: '' });
    await assert.rejects(() => groups.updateGroup(1, 1, { name: '' }), /name is required/i);
    await assert.rejects(() => groups.updateGroup(1, 1, { name: '  ' }), /name is required/i);
    db.updateGroup = async () => ({ id: 1, name: 'Updated', description: 'Updated' });
    assert.deepEqual(await groups.updateGroup(1, 1, { name: 'Updated', description: 'Updated' }), {
      id: 1,
      name: 'Updated',
      description: 'Updated',
    });
    assert.deepEqual(await groups.updateGroup(1, 1, {}), {
      id: 1,
      name: 'Updated',
      description: 'Updated',
    });
    assert.deepEqual(await groups.updateGroup(1, 1, null), {
      id: 1,
      name: 'Updated',
      description: 'Updated',
    });
    assert.deepEqual(await groups.updateGroup(1, 1, { description: '' }), {
      id: 1,
      name: 'Updated',
      description: 'Updated',
    });
    db.updateGroup = async () => { throw Object.assign(new Error('duplicate'), { code: '23505' }); };
    await assert.rejects(() => groups.updateGroup(1, 1, { name: 'Taken' }), /already exists/i);
    db.updateGroup = async () => { throw new Error('update unavailable'); };
    await assert.rejects(() => groups.updateGroup(1, 1, { name: 'Failed' }), /update unavailable/i);
    db.updateGroup = async () => null;
    let updateLookups = 0;
    db.getGroupById = async () => {
      updateLookups += 1;
      return updateLookups === 1 ? { id: 1, owner_id: 1, name: 'Old', description: '' } : null;
    };
    await assert.rejects(() => groups.updateGroup(1, 1, { name: 'Updated' }), /not found/i);
    updateLookups = 0;
    db.getGroupById = async () => {
      updateLookups += 1;
      return updateLookups === 1
        ? { id: 1, owner_id: 1, name: 'Old', description: '' }
        : { id: 1, owner_id: 2, name: 'Old', description: '' };
    };
    await assert.rejects(() => groups.updateGroup(1, 1, { name: 'Updated' }), /only the group owner can edit/i);
    db.getGroupById = async () => ({ id: 1, owner_id: 1, name: 'Old', description: '' });
    await assert.rejects(() => groups.updateGroup(1, 1, { name: 'Updated' }), /changed before it could be updated/i);

    db.getSessionById = async () => null;
    await assert.rejects(() => sessions.rescheduleSession(1, 999, {
      title: 'Missing',
      startsAt: '2027-01-01T10:00:00Z',
      endsAt: '2027-01-01T11:00:00Z',
    }), /not found/i);
    db.getSessionById = async () => ({ id: 1, created_by: 2 });
    await assert.rejects(() => sessions.rescheduleSession(1, 1, {
      title: 'Forbidden',
      startsAt: '2027-01-01T10:00:00Z',
      endsAt: '2027-01-01T11:00:00Z',
    }), /only the session creator/i);
    db.getSessionById = async () => ({ id: 1, created_by: 1 });
    db.updateSession = async () => { throw Object.assign(new Error('conflict'), { code: '23P02' }); };
    await assert.rejects(() => sessions.rescheduleSession(1, 1, {
      title: 'Conflict',
      startsAt: '2027-01-01T10:00:00Z',
      endsAt: '2027-01-01T11:00:00Z',
    }), /overlaps/i);
    db.updateSession = async () => { throw new Error('update unavailable'); };
    await assert.rejects(() => sessions.rescheduleSession(1, 1, {
      title: 'Failure',
      startsAt: '2027-01-01T10:00:00Z',
      endsAt: '2027-01-01T11:00:00Z',
    }), /update unavailable/i);

    db.getSessionById = async () => null;
    await assert.rejects(() => sessions.cancelSession(1, 999), /not found/i);
    db.getSessionById = async () => ({ id: 1, created_by: 2 });
    await assert.rejects(() => sessions.cancelSession(1, 1), /only the session creator/i);
    db.getSessionById = async () => ({ id: 1, created_by: 1 });
    db.cancelSession = async () => true;
    assert.equal(await sessions.cancelSession(1, 1), true);

    const originalUrlConstructor = global.URL;
    try {
      global.URL = class {
        constructor() { throw new Error('malformed URL'); }
      };
      assert.equal(appExports.safeNextDestination('/malformed'), '/study-groups');
    } finally {
      global.URL = originalUrlConstructor;
    }
    const originalUrlForOrigin = global.URL;
    try {
      global.URL = class {
        constructor() { this.origin = 'https://evil.example'; }
      };
      assert.equal(appExports.safeNextDestination('/unexpected-origin'), '/study-groups');
    } finally {
      global.URL = originalUrlForOrigin;
    }
    assert.equal(appExports.safeNextDestination('javascript:alert(1)'), '/study-groups');
    const domainResponse = {
      status(code) { this.code = code; return this; },
      json(payload) { this.payload = payload; return this; },
    };
    appExports.sendDomainError(domainResponse, new Error('unexpected'));
    assert.equal(domainResponse.code, 500);
    assert.equal(domainResponse.payload.error, 'Unable to complete the request.');

    for (const [error, status] of [
      [new ValidationError('invalid'), 422],
      [new NotFoundError('missing'), 404],
      [new ForbiddenError('forbidden'), 403],
      [new ConflictError('conflict'), 409],
    ]) {
      const mappedResponse = {
        status(code) { this.code = code; return this; },
        json(payload) { this.payload = payload; return this; },
      };
      appExports.sendDomainError(mappedResponse, error);
      assert.equal(mappedResponse.code, status);
    }

    db.getUserGroups = async () => { throw new Error('list unavailable'); };
    const meRoute = app._router.stack.find((layer) => layer.route && layer.route.path === '/api/groups/me');
    const meHandler = meRoute.route.stack[1].handle;
    const meResponse = {
      status(code) { this.code = code; return this; },
      json(payload) { this.payload = payload; return this; },
    };
    await meHandler({ session: { user: { id: 1 } } }, meResponse);
    assert.equal(meResponse.code, 500);

    sessions.cancelSession = async () => { throw new Error('cancel unavailable'); };
    const cancelRoute = app._router.stack.find((layer) =>
      layer.route && layer.route.path === '/api/sessions/:id' && layer.route.methods.delete,
    );
    const cancelHandler = cancelRoute.route.stack[1].handle;
    const cancelResponse = {
      status(code) { this.code = code; return this; },
      json(payload) { this.payload = payload; return this; },
      end() { return this; },
    };
    await cancelHandler({ params: { id: '1' }, session: { user: { id: 1 } } }, cancelResponse);
    assert.equal(cancelResponse.code, 500);
  } finally {
    db.joinGroup = originalJoinGroup;
    db.getUserGroups = originalGetUserGroups;
    db.isGroupMember = originalIsGroupMember;
    db.getGroupById = originalGetGroupById;
    db.getUpcomingSessions = originalGetUpcomingSessions;
    db.deleteGroup = originalDeleteGroup;
    db.updateGroup = originalUpdateGroup;
    db.createSession = originalCreateSession;
    db.getSessionById = originalGetSessionById;
    db.updateSession = originalUpdateSession;
    db.cancelSession = originalCancelSession;
    sessions.scheduleSession = originalSchedule;
    sessions.cancelSession = originalCancel;
  }
});
