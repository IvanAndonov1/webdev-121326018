const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://127.0.0.1:5432/studysync_test';
process.env.SESSION_SECRET = 'synthetic-session-signing-fixture-for-regressions';

const db = require('../src/db');
const { createApp } = require('../src/app');

function invokePost(app, path, input = {}) {
  const handlers = app._router.stack.find((layer) => layer.route?.path === path && layer.route.methods.post).route.stack;
  const { headers = {}, contentType = 'application/json', ...fields } = input;
  return new Promise((resolve, reject) => {
    const req = {
      protocol: 'http',
      ip: '127.0.0.1',
      get: (name) => ({ host: 'studysync.invalid', ...headers })[name.toLowerCase()],
      is: (type) => type === contentType,
      ...fields,
    };
    const response = { status: 200, headers: {} };
    const res = {
      status(code) { response.status = code; return this; },
      set(name, value) { response.headers[name.toLowerCase()] = value; return this; },
      redirect(location) { resolve({ ...response, status: 302, location }); },
      json(body) { resolve({ ...response, body }); },
    };
    let index = 0;
    function next(error) {
      if (error) return reject(error);
      Promise.resolve().then(() => handlers[index++].handle(req, res, next)).catch(reject);
    }
    next();
  });
}

test('AUD-03 only same-origin browser forms may reach password verification', async (t) => {
  const lookup = t.mock.method(db, 'getUserByEmail', async () => null);
  const app = createApp();
  const body = { email: 'student@example.invalid', password: 'synthetic-password' };
  const submit = (headers) => invokePost(app, '/login', {
    headers, body, contentType: 'application/x-www-form-urlencoded',
  });

  assert.equal((await submit({ origin: 'https://other.invalid' })).status, 403);
  assert.equal((await submit({})).status, 403);
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal((await submit({ origin: 'http://studysync.invalid' })).status, 401);
  assert.equal(lookup.mock.callCount(), 1);
});

test('AUD-04 password verification does equivalent work for unknown and Google-only users', async (t) => {
  const localHash = 'synthetic-existing-hash';
  t.mock.method(db, 'getUserByEmail', async (email) => {
    if (email.startsWith('local')) return { id: 1, password_hash: localHash };
    if (email.startsWith('google')) return { id: 2, password_hash: null };
    return null;
  });
  const compare = t.mock.method(db, 'verifyPassword', async () => false);
  const app = createApp();
  for (const prefix of ['local', 'google', 'unknown']) {
    const body = { email: prefix + '@example.invalid', password: 'synthetic-password' };
    assert.equal((await invokePost(app, '/login', { body })).status, 401);
  }
  assert.equal(compare.mock.callCount(), 3);
  const [, googleHash] = compare.mock.calls[1].arguments;
  assert.match(googleHash, /^\$2[ab]\$12\$/);
  assert.equal(compare.mock.calls[2].arguments[1], googleHash);

  compare.mock.mockImplementation(async () => true);
  const body = { email: 'google@example.invalid', password: 'synthetic-password' };
  assert.equal((await invokePost(app, '/login', { body })).status, 401);
});

test('AUD-04 account and client request budgets stop verification before account lookup', async (t) => {
  const lookup = t.mock.method(db, 'getUserByEmail', async () => null);
  t.mock.method(db, 'verifyPassword', async () => false);
  const clock = t.mock.method(Date, 'now', () => 0);
  const app = createApp();

  async function attempt(email, ip) {
    return invokePost(app, '/login', { ip, body: { email, password: 'synthetic-password' } });
  }

  for (let index = 0; index < 10; index++) {
    assert.equal((await attempt('student@example.invalid', `192.0.2.${index + 1}`)).status, 401);
  }
  const rejected = await attempt('STUDENT@example.invalid', '192.0.2.15');
  assert.equal(rejected.status, 429);
  assert.ok(Number(rejected.headers['retry-after']) > 0);
  assert.equal(lookup.mock.callCount(), 10);

  for (let index = 0; index < 40; index++) {
    assert.equal((await attempt(`student${index}@example.invalid`, '192.0.2.20')).status, 401);
  }
  assert.equal((await attempt('other@example.invalid', '192.0.2.20')).status, 429);
  assert.equal(lookup.mock.callCount(), 50);

  clock.mock.mockImplementation(() => 15 * 60 * 1000);
  assert.equal((await attempt('student@example.invalid', '192.0.2.20')).status, 401);
});
