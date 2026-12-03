const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://127.0.0.1:5432/studysync_test';
process.env.SESSION_SECRET = 'synthetic-mutation-session-signing-fixture';
process.env.PUBLIC_BASE_URL = 'https://study.example.test';

const { createApp } = require('../src/app');
const groups = require('../src/services/groups');

async function invoke(app, method, path, headers, session, record = {}) {
  const handlers = app._router.stack.find((layer) => layer.route?.path === path
    && layer.route.methods[method.toLowerCase()]).route.stack;
  const req = {
    method, route: { path }, session, params: { id: '1' },
    get: (name) => headers[name.toLowerCase()],
    is: (type) => headers['content-type'] === type,
  };
  const res = {
    status(code) { record.status = code; return this; },
    json(body) { record.body = body; },
    clearCookie() {},
    redirect(location) { record.status = 302; record.location = location; },
  };
  let index = 0;
  const next = () => handlers[index++].handle(req, res, next);
  await next();
  return record;
}

test('R4 authenticated join rejects foreign and sibling origins before the service', async (t) => {
  const join = t.mock.method(groups, 'joinGroup', async () => ({ id: 1 }));
  const app = createApp();
  const session = { user: { id: 1 } };
  const path = '/api/groups/:id/join';
  for (const headers of [
    { origin: 'https://outside.invalid', 'sec-fetch-site': 'cross-site' },
    { origin: 'https://sibling.example.test', host: 'sibling.example.test', 'sec-fetch-site': 'same-site' },
    { origin: 'https://sibling.example.test' },
    { origin: 'null', referer: 'https://study.example.test/groups' },
    { referer: 'https://sibling.example.test/groups' },
    { 'sec-fetch-site': 'same-site', 'x-studysync-request': '1' },
    {},
  ]) {
    assert.equal((await invoke(app, 'POST', path, headers, session)).status, 403, JSON.stringify(headers));
  }
  assert.equal(join.mock.callCount(), 0);

  for (const headers of [
    { origin: 'https://study.example.test', 'sec-fetch-site': 'same-origin' },
    { referer: 'https://study.example.test/groups' },
    { 'sec-fetch-site': 'same-origin' },
    { 'content-type': 'application/json' },
    { 'x-studysync-request': '1' },
  ]) {
    assert.equal((await invoke(app, 'POST', path, headers, session)).status, 201);
  }
  assert.equal(join.mock.callCount(), 5);
  assert.equal((await invoke(app, 'POST', path, {}, {})).status, 401);
});

test('every API mutation uses the origin check before processing authenticated requests', async () => {
  const app = createApp();
  const mutations = [
    ['POST', '/api/groups'],
    ['POST', '/api/groups/:id/join'],
    ['PATCH', '/api/groups/:id'],
    ['DELETE', '/api/groups/:id'],
    ['POST', '/api/groups/:id/sessions'],
    ['PATCH', '/api/sessions/:id'],
    ['DELETE', '/api/sessions/:id'],
    ['POST', '/api/model/suggestions'],
  ];
  for (const [method, path] of mutations) {
    const headers = { origin: 'https://sibling.example.test', 'sec-fetch-site': 'same-site' };
    const response = await invoke(app, method, path, headers, { user: { id: 1 } });
    assert.equal(response.status, 403, method + ' ' + path);
    assert.deepEqual(response.body, { error: 'Request must originate from StudySync.' });
  }
});

test('R4 logout rejects an untrusted source without destroying the session', async () => {
  const app = createApp();
  let destroyed = 0;
  const session = { user: { id: 1 }, destroy(callback) { destroyed++; callback(); } };
  const paths = [
    { origin: 'https://sibling.example.test', 'sec-fetch-site': 'same-site' },
    { origin: 'https://outside.invalid' },
    {},
  ];
  for (const headers of paths) {
    assert.equal((await invoke(app, 'POST', '/logout', headers, session)).status, 403);
  }
  assert.equal(destroyed, 0);
  assert.equal((await invoke(app, 'POST', '/logout', { origin: 'https://study.example.test' }, session)).location, '/login');
  assert.equal(destroyed, 1);
});
