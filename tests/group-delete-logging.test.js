const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://127.0.0.1:5432/studysync_test';
process.env.SESSION_SECRET = 'synthetic-delete-session-signing-fixture';

const { createApp } = require('../src/app');
const groups = require('../src/services/groups');

test('R6 unexpected group DELETE errors log the method and route template', async (t) => {
  t.mock.method(groups, 'deleteGroup', async () => { throw new Error('private-detail'); });
  const log = t.mock.method(console, 'error', () => {});
  const path = '/api/groups/:id';
  const route = createApp()._router.stack.find((layer) => layer.route?.path === path && layer.route.methods.delete).route;
  const res = {
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; },
  };
  await route.stack.at(-1).handle({
    method: 'DELETE', route, params: { id: '1' }, session: { user: { id: 1 } },
  }, res);
  assert.equal(res.code, 500);
  assert.deepEqual(res.body, { error: 'Unable to complete the request.' });
  const diagnostic = JSON.parse(log.mock.calls[0].arguments[0]);
  assert.equal(diagnostic.method, 'DELETE');
  assert.equal(diagnostic.route, path);
  assert.doesNotMatch(JSON.stringify(diagnostic), /private-detail/);
});
