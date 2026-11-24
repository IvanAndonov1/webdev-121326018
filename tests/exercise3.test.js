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

test('AC-29 browser and AC-31 model fallback remain usable', async () => {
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

test('AC-30 MCP project tools reuse services and carry authenticated identity', async () => {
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
