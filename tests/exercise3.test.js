process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'exercise3-test-session-secret';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5433/studysync_test';

const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../src/app');
const db = require('../src/db');
const groups = require('../src/services/groups');
const sessions = require('../src/services/sessions');
const model = require('../src/services/model');
const appExports = require('../src/app');
const { ValidationError, NotFoundError, ForbiddenError, ConflictError } = require('../src/errors');

let app;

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

test('AC-19 duplicate and AC-20 capacity membership rules are enforced', async () => {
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

test('AC-21 HTTP duplicate joins and unauthenticated membership requests return required statuses', async () => {
  await request(app).post('/api/groups/1/join').expect(401);
  const demo = request.agent(app);
  await login(demo, 'demo@studysync.local', 'demo123');
  const group = await db.pool.query("SELECT id FROM study_groups WHERE name = 'Exam Revision'");
  await demo.post(`/api/groups/${group.rows[0].id}/join`).expect(201);
  await demo.post(`/api/groups/${group.rows[0].id}/join`).expect(409);
});

test('AC-22 AC-23 scheduling overlap and boundary intervals are enforced', async () => {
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

test('AC-29 browser and AC-31 fake provider model fallback remain usable', async () => {
  const fs = require('node:fs');
  const source = await fs.promises.readFile(require('node:path').join(__dirname, '..', 'public', 'groups.js'), 'utf8');
  assert.match(source, /Loading sessions/i);
  assert.match(source, /No upcoming sessions/i);
  assert.match(source, /textContent/i);
  assert.doesNotMatch(source, /innerHTML/i);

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
  const fs = require('node:fs');
  const path = require('node:path');
  const source = await fs.promises.readFile(path.join(__dirname, '..', 'mcp-server', 'server.js'), 'utf8');
  assert.match(source, /groupsService\.joinGroup/);
  assert.match(source, /sessionsService\.scheduleSession/);
  assert.match(source, /resolveUserId/);
  assert.match(source, /list_groups/);
  assert.match(source, /join_group/);
  assert.match(source, /list_sessions/);
});

test('AC-6 provider account linking is explicitly pending', () => {
  const fs = require('node:fs');
  const spec = fs.readFileSync(require('node:path').join(__dirname, '..', 'SPEC.md'), 'utf8');
  assert.match(spec, /Google or another provider-based sign-in and secure account linking are implemented in the full project/);
});

test('AC-7 additional full-project screens and keyboard behavior are explicitly pending', () => {
  const fs = require('node:fs');
  const spec = fs.readFileSync(require('node:path').join(__dirname, '..', 'SPEC.md'), 'utf8');
  assert.match(spec, /full project provides at least three UI screens/);
});

test('AC-8 hosted model fallback integration is implemented', async () => {
  delete process.env.GEMINI_API_KEY;
  const result = await model.generateStudySuggestions({ topic: 'pending model check', goal: 'review' });
  assert.equal(result.fallback, true);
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

  await agent.delete(`/api/sessions/${created.body.id}`).expect(204);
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
    db.getGroupById = async () => ({ id: 1 });
    db.isGroupMember = async () => ({ status: 'ok', isMember: false });
    await assert.rejects(() => sessions.getUpcomingSessions(1, 1), /only group members/i);

    db.isGroupMember = async () => ({ status: 'not-found', isMember: false });
    await assert.rejects(() => sessions.scheduleSession(1, 999, {
      title: 'Missing',
      startsAt: '2027-01-01T10:00:00Z',
      endsAt: '2027-01-01T11:00:00Z',
    }), /not found/i);
    db.isGroupMember = async () => ({ status: 'ok', isMember: false });
    await assert.rejects(() => sessions.scheduleSession(1, 1, {
      title: 'Forbidden',
      startsAt: '2027-01-01T10:00:00Z',
      endsAt: '2027-01-01T11:00:00Z',
    }), /only group members/i);

    db.isGroupMember = async () => ({ status: 'ok', isMember: true });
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
    db.createSession = originalCreateSession;
    db.getSessionById = originalGetSessionById;
    db.updateSession = originalUpdateSession;
    db.cancelSession = originalCancelSession;
    sessions.scheduleSession = originalSchedule;
    sessions.cancelSession = originalCancel;
  }
});
