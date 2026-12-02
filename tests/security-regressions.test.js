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
