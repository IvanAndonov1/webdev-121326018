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
  assert.equal((await submit({ origin: process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 3000}` })).status, 401);
  assert.equal(lookup.mock.callCount(), 1);
});

test('login rejects cross-site metadata and invalid referers before checking credentials', async (t) => {
  const lookup = t.mock.method(db, 'getUserByEmail', async () => null);
  t.mock.method(db, 'verifyPassword', async () => false);
  const originalBaseUrl = process.env.PUBLIC_BASE_URL;
  process.env.PUBLIC_BASE_URL = 'https://studysync.invalid';
  t.after(() => {
    if (originalBaseUrl === undefined) delete process.env.PUBLIC_BASE_URL;
    else process.env.PUBLIC_BASE_URL = originalBaseUrl;
  });

  const app = createApp();
  const body = { email: 'student@example.invalid', password: 'synthetic-password' };
  const submit = (headers) => invokePost(app, '/login', {
    headers, body, contentType: 'application/x-www-form-urlencoded',
  });

  assert.equal((await submit({ 'sec-fetch-site': 'cross-site', origin: 'https://studysync.invalid' })).status, 403);
  assert.equal((await submit({ referer: 'invalid referer' })).status, 403);
  assert.equal((await submit({ referer: 'https://other.invalid/login' })).status, 403);
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal((await submit({ referer: 'https://studysync.invalid/login' })).status, 401);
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

test('AUD-05 model budget limits a user and all users before provider dispatch', async (t) => {
  const priorKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'synthetic-provider-key';
  t.after(() => {
    if (priorKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = priorKey;
  });
  const model = require('../src/services/model');
  const provider = t.mock.method(model, 'generateStudySuggestions', async () => ({
    suggestions: ['Synthetic suggestion'], source: 'model', fallback: false,
  }));
  const clock = t.mock.method(Date, 'now', () => 0);
  const app = createApp();
  const request = (id) => invokePost(app, '/api/model/suggestions', {
    session: { user: { id } }, body: { topic: 'graphs' },
  });

  for (let user = 1; user <= 12; user++) {
    for (let index = 0; index < 10; index++) {
      assert.equal((await request(user)).body.fallback, false);
    }
    const limited = await request(user);
    assert.equal(limited.status, 200);
    assert.equal(limited.body.fallback, true);
  }
  assert.equal((await request(13)).body.fallback, true);
  assert.equal(provider.mock.callCount(), 120);

  clock.mock.mockImplementation(() => 60_000);
  assert.equal((await request(1)).body.fallback, false);
  assert.equal(provider.mock.callCount(), 121);
});

test('AUD-07 the public asset middleware only delegates approved asset paths', async (t) => {
  const express = require('express');
  const staticHandler = t.mock.fn((req, res) => res.send(req.path));
  t.mock.method(express, 'static', () => staticHandler);
  const app = createApp();
  const healthIndex = app._router.stack.findIndex((layer) => layer.route?.path === '/health');
  const serveAsset = app._router.stack[healthIndex + 1].handle;

  function request(path) {
    return new Promise((resolve) => serveAsset({ path }, { send: resolve }, () => resolve(null)));
  }

  assert.equal(await request('/unlisted-page.html'), null);
  assert.equal(await request('/groups.html'), null);
  assert.equal(await request('/sessions.html'), null);
  assert.equal(await request('/styles.css'), '/styles.css');
  assert.equal(staticHandler.mock.callCount(), 1);
});

test('AUD-10 failed rollback discards the client and preserves the transaction error', async (t) => {
  const operationError = new Error('synthetic transaction failure');
  const rollbackError = new Error('synthetic rollback failure');
  const release = t.mock.fn();
  t.mock.method(db.pool, 'connect', async () => ({
    release,
    async query(statement) {
      if (statement === 'BEGIN') return;
      if (statement === 'ROLLBACK') throw rollbackError;
      throw operationError;
    },
  }));

  const [result] = await Promise.allSettled([db.joinGroup(1, 1)]);
  assert.equal(release.mock.callCount(), 1);
  assert.equal(release.mock.calls[0].arguments[0], rollbackError);
  assert.equal(result.status, 'rejected');
  assert.equal(result.reason, operationError);
});

test('AUD-16 Google account creation keeps verified email out of the display name', async (t) => {
  const googleAuth = require('../src/services/google-auth');
  const email = 'private-student@example.invalid';
  t.mock.method(db, 'getUsersByNormalizedEmail', async () => []);
  t.mock.method(db, 'getUserByGoogleSub', async () => null);
  const create = t.mock.method(db, 'createGoogleUser', async (record) => ({ id: 1, ...record }));

  for (const [index, name] of [undefined, '  ', 'PRIVATE-STUDENT@example.invalid', 'Student Name'].entries()) {
    await googleAuth.resolveGoogleAccount({ email, email_verified: true, sub: `synthetic-sub-${index}`, name });
  }
  assert.deepEqual(create.mock.calls.map(({ arguments: [record] }) => record.name), [
    'StudySync User', 'StudySync User', 'StudySync User', 'Student Name',
  ]);
  assert.ok(create.mock.calls.every(({ arguments: [record] }) => record.email === email));
});
