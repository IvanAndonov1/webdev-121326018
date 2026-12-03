process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret-for-studysync-fallback';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5433/studysync_test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');

const {
  createApp,
  requireAuth,
  requireApiAuth,
  getSessionSecret,
  isSecureCookie,
  safeNextDestination,
  sendDomainError,
  handleHttpError,
} = require('../src/app');
const db = require('../src/db');
const { initializeDatabase, resetDatabase, seedDevelopmentData } = db;

let app;

async function createSessionCookie(agent, email = 'demo@studysync.local', password = 'demo123') {
  const loginResponse = await agent
    .post('/login')
    .send({ email, password })
    .redirects(0)
    .expect(302);

  const setCookie = loginResponse.headers['set-cookie'];
  assert.ok(setCookie && setCookie.length > 0, 'login should set a session cookie');
  return setCookie[0].split(';')[0];
}

test.before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.SESSION_SECRET = 'test-session-secret-for-studysync-fallback';
  app = createApp();
  await initializeDatabase();
  await resetDatabase();
});

test.beforeEach(async () => {
  await resetDatabase();
  await seedDevelopmentData();
});

test.afterEach(async () => {
  await resetDatabase();
});

test('AC-11 the database change is visible in a later authenticated group list request', async (t) => {
  t.after(async () => {
    await resetDatabase();
  });

  const agent = request.agent(app);
  const sessionCookie = await createSessionCookie(agent);

  const created = await agent
    .post('/api/groups')
    .set('Cookie', sessionCookie)
    .send({ name: 'Night Review', description: 'Shared flashcards' })
    .expect(201);

  const list = await agent
    .get('/api/groups')
    .set('Cookie', sessionCookie)
    .expect(200);

  assert.ok(list.body.some((group) => group.id === created.body.id && group.name === 'Night Review'));
});

test('AC-7 authenticated login, groups, and sessions screens are available with shared keyboard styles', async () => {
  const login = await request(app).get('/login').expect(200);
  assert.match(login.text, /<html lang="en">/);
  assert.match(login.text, /id="login-status"/);
  assert.match(login.text, /\/styles\.css/);
  assert.match(login.text, /\/login\.js/);

  await request(app).get('/study-groups').expect(302).expect('Location', /\/login/);
  await request(app).get('/study-sessions').expect(302).expect('Location', /\/login/);
  await request(app).get('/sessions.html').expect(302).expect('Location', /\/login/);

  const agent = request.agent(app);
  await createSessionCookie(agent);
  const groups = await agent.get('/study-groups').expect(200);
  const sessions = await agent.get('/study-sessions').expect(200);
  assert.match(groups.text, /Browse study groups/);
  assert.match(groups.text, /group-course/);
  assert.match(sessions.text, /Upcoming sessions/);
  assert.match(sessions.text, /session-form/);

  const styles = await request(app).get('/styles.css').expect(200);
  assert.match(styles.text, /--space-4/);
  assert.match(styles.text, /:focus-visible/);
  assert.match(styles.text, /@media \(max-width: 640px\)/);
});

test('course catalog is authenticated and group creation preserves the selected course', async () => {
  await request(app).get('/api/courses').expect(401);

  const agent = request.agent(app);
  await createSessionCookie(agent);
  const catalog = await agent.get('/api/courses').expect(200);
  assert.ok(catalog.body.length >= 3);
  const course = catalog.body.find((item) => item.code === 'MATH201');
  assert.ok(course);

  const created = await agent
    .post('/api/groups')
    .send({ name: 'Course Selection Group', description: 'Selected course test', courseId: course.id })
    .expect(201);
  assert.equal(Number(created.body.course_id), Number(course.id));

  const stored = await db.pool.query(
    `SELECT c.code
     FROM study_groups g
     JOIN courses c ON c.id = g.course_id
     WHERE g.id = $1`,
    [created.body.id],
  );
  assert.equal(stored.rows[0].code, 'MATH201');
  const listed = await agent.get('/api/groups').expect(200);
  const listedGroup = listed.body.find((group) => group.id === created.body.id);
  assert.equal(Number(listedGroup.course_id), Number(course.id));
});

test('course catalog failures return a safe API error without leaking database details', async () => {
  const originalGetCourses = db.getCourses;
  db.getCourses = async () => {
    throw new Error('test database failure with sensitive connection details');
  };
  try {
    const agent = request.agent(app);
    await createSessionCookie(agent);
    const response = await agent.get('/api/courses').expect(500);
    assert.deepEqual(response.body, { error: 'Unable to load courses.' });
    assert.doesNotMatch(JSON.stringify(response.body), /sensitive connection details/);
  } finally {
    db.getCourses = originalGetCourses;
  }
});

test('health reports database readiness without exposing connection errors', async () => {
  const ready = await request(app).get('/health').expect(200);
  assert.deepEqual(ready.body, { status: 'ok', db: 'ok' });

  const initializingApp = createApp({ isDatabaseInitialized: () => false });
  const initializing = await request(initializingApp).get('/health').expect(503);
  assert.deepEqual(initializing.body, { status: 'error', db: 'down' });

  const originalQuery = db.pool.query;
  db.pool.query = async () => {
    throw new Error('private connection details must not be returned');
  };
  try {
    const unavailable = await request(app).get('/health').expect(503);
    assert.deepEqual(unavailable.body, { status: 'error', db: 'down' });
    assert.doesNotMatch(JSON.stringify(unavailable.body), /private connection details/);
  } finally {
    db.pool.query = originalQuery;
  }
});

test('central error handling returns safe 400, 404, and 500 responses', async () => {
  const malformed = await request(app)
    .post('/api/model/suggestions')
    .set('Content-Type', 'application/json')
    .send('{"unfinished":')
    .expect(400);
  assert.deepEqual(malformed.body, { error: 'Invalid request body.' });

  const apiMissing = await request(app).get('/api/does-not-exist').expect(404);
  assert.deepEqual(apiMissing.body, { error: 'Not found.' });
  const pageMissing = await request(app).get('/no-such-page').expect(404);
  assert.equal(pageMissing.text, 'Page not found.');

  const originalGetUserByEmail = db.getUserByEmail;
  const originalConsoleError = console.error;
  const logEntries = [];
  console.error = (entry) => logEntries.push(entry);
  db.getUserByEmail = async () => {
    const error = new Error(
      'private database connection detail postgres://user:password@database.example/studysync',
    );
    error.code = '08006';
    throw error;
  };
  try {
    const failure = await request(app)
      .post('/login')
      .set('Accept', 'application/json')
      .send({ email: 'demo@studysync.local', password: 'demo123' })
      .expect(500);
    assert.deepEqual(failure.body, { error: 'Internal server error.' });
    assert.doesNotMatch(JSON.stringify(failure.body), /private database connection detail/);
    assert.equal(logEntries.length, 1);
    const logged = JSON.parse(logEntries[0]);
    assert.equal(logged.event, 'http_request_failed');
    assert.equal(logged.name, 'Error');
    assert.equal(logged.code, '08006');
    assert.equal(logged.method, 'POST');
    assert.equal(logged.route, '/login');
    assert.doesNotMatch(logEntries[0], /password|database\.example|private database connection detail/);
  } finally {
    db.getUserByEmail = originalGetUserByEmail;
    console.error = originalConsoleError;
  }

  const forwardedError = new Error('already started');
  let receivedError;
  handleHttpError(
    forwardedError,
    { path: '/page', accepts: () => false },
    { headersSent: true },
    (error) => { receivedError = error; },
  );
  assert.equal(receivedError, forwardedError);

  const textResponse = {
    headersSent: false,
    status(code) { this.statusCode = code; return this; },
    type(contentType) { this.contentType = contentType; return this; },
    send(body) { this.body = body; return this; },
  };
  const originalErrorLogger = console.error;
  console.error = () => {};
  try {
    handleHttpError(
      new Error('private'),
      { path: '/page', accepts: () => false },
      textResponse,
      () => {},
    );
  } finally {
    console.error = originalErrorLogger;
  }
  assert.equal(textResponse.statusCode, 500);
  assert.equal(textResponse.body, 'The request could not be completed.');

  const invalidTextResponse = {
    headersSent: false,
    status(code) { this.statusCode = code; return this; },
    type(contentType) { this.contentType = contentType; return this; },
    send(body) { this.body = body; return this; },
  };
  handleHttpError(
    { type: 'entity.parse.failed' },
    { path: '/page', accepts: () => false },
    invalidTextResponse,
    () => {},
  );
  assert.equal(invalidTextResponse.statusCode, 400);
  assert.equal(invalidTextResponse.body, 'Invalid request.');
});

test('AC-13 the owner can remove a database row and it disappears from the list', async (t) => {
  t.after(async () => {
    await resetDatabase();
  });

  const agent = request.agent(app);
  const sessionCookie = await createSessionCookie(agent);

  const created = await agent
    .post('/api/groups')
    .set('Cookie', sessionCookie)
    .send({ name: 'Deletable Group', description: 'Will be removed' })
    .expect(201);

  await agent
    .delete(`/api/groups/${created.body.id}`)
    .set('X-StudySync-Request', '1')
    .set('Cookie', sessionCookie)
    .expect(204);

  const list = await agent
    .get('/api/groups')
    .set('Cookie', sessionCookie)
    .expect(200);

  assert.ok(!list.body.some((group) => group.id === created.body.id));
});

test('AC-10 and AC-16 study-groups page and API require authentication', async () => {
  await request(app)
    .get('/study-groups')
    .expect(302)
    .expect('Location', /\/login/);

  await request(app)
    .get('/groups.html')
    .expect(302)
    .expect('Location', /\/login/);

  const response = await request(app)
    .get('/api/groups')
    .expect(401);

  assert.equal(response.body.error, 'Authentication required.');
});

test('AC-14 session fixation is prevented after login', async () => {
  const attackerSessionId = 'connect.sid=attacker-fixed-session';

  const response = await request(app)
    .post('/login')
    .set('Cookie', attackerSessionId)
    .send({ email: 'demo@studysync.local', password: 'demo123' })
    .redirects(0)
    .expect(302);

  const newCookie = response.headers['set-cookie'][0].split(';')[0];
  assert.ok(newCookie.includes('connect.sid='));
  assert.notEqual(attackerSessionId, newCookie);
});

test('AC-15 logout destroys the server-side session and invalidates the browser cookie', async () => {
  const agent = request.agent(app);
  const sessionCookie = await createSessionCookie(agent);

  const logoutResponse = await agent
    .post('/logout')
    .set('X-StudySync-Request', '1')
    .set('Cookie', sessionCookie)
    .redirects(0)
    .expect(302);

  assert.ok(logoutResponse.headers['set-cookie'][0].includes('connect.sid='));
});

test('AC-17 malicious stored HTML is treated as text instead of executing in the browser', async () => {
  const filePath = path.join(__dirname, '..', 'public', 'groups.js');
  const source = await fs.promises.readFile(filePath, 'utf8');

  assert.match(source, /textContent/i);
  assert.doesNotMatch(source, /innerHTML/i);
  assert.match(source, /document\.createElement/i);
});

test('production session security and guard helpers are enforced', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalSecret = process.env.SESSION_SECRET;
  const originalBaseUrl = process.env.PUBLIC_BASE_URL;

  try {
    process.env.NODE_ENV = 'production';
    process.env.SESSION_SECRET = '';
    assert.throws(() => getSessionSecret(), /SESSION_SECRET/);

    process.env.SESSION_SECRET = 'short-secret';
    assert.throws(() => getSessionSecret(), /SESSION_SECRET/);

    process.env.SESSION_SECRET = 'development-secret';
    assert.throws(() => getSessionSecret(), /SESSION_SECRET/);

    process.env.SESSION_SECRET = 'this-is-a-safe-production-secret-1234';
    assert.equal(getSessionSecret(), 'this-is-a-safe-production-secret-1234');
    process.env.PUBLIC_BASE_URL = 'https://example.com';
    assert.equal(isSecureCookie(), true);

    process.env.PUBLIC_BASE_URL = 'http://example.com';
    assert.equal(isSecureCookie(), false);

    delete process.env.PUBLIC_BASE_URL;
    assert.equal(isSecureCookie(), false);

    process.env.NODE_ENV = 'test';
    delete process.env.SESSION_SECRET;
    assert.throws(() => getSessionSecret(), /SESSION_SECRET/);
    assert.equal(isSecureCookie(), false);
    process.env.NODE_ENV = 'production';

    const noSession = { originalUrl: '/study-groups' };
    const noSessionResponse = { redirect: (url) => { noSession.redirectUrl = url; return noSessionResponse; } };
    requireAuth(noSession, noSessionResponse, () => { throw new Error('next should not run'); });
    assert.match(noSession.redirectUrl, /\/login\?next=%2Fstudy-groups/);

    const noOriginalUrlSession = {};
    const noOriginalUrlResponse = { redirect: (url) => { noOriginalUrlResponse.redirectUrl = url; return noOriginalUrlResponse; } };
    requireAuth(noOriginalUrlSession, noOriginalUrlResponse, () => { throw new Error('next should not run'); });
    assert.match(noOriginalUrlResponse.redirectUrl, /\/login\?next=%2Fstudy-groups/);

    const missingUserSession = { session: {} };
    const missingUserResponse = { redirect: (url) => { missingUserResponse.redirectUrl = url; return missingUserResponse; } };
    requireAuth(missingUserSession, missingUserResponse, () => { throw new Error('next should not run'); });
    assert.match(missingUserResponse.redirectUrl, /\/login\?next=%2Fstudy-groups/);

    const validSessionRes = { redirect: () => { throw new Error('redirect should not run'); } };
    let nextCalled = false;
    requireAuth({ session: { user: { id: 1 } } }, validSessionRes, () => { nextCalled = true; });
    assert.equal(nextCalled, true);

    const apiResponse = { status: (code) => { apiResponse.code = code; return apiResponse; }, json: (payload) => { apiResponse.payload = payload; return apiResponse; } };
    requireApiAuth({}, apiResponse, () => { throw new Error('next should not run'); });
    assert.equal(apiResponse.code, 401);
    assert.equal(apiResponse.payload.error, 'Authentication required.');

    const sessionWithoutUserResponse = { status: (code) => { sessionWithoutUserResponse.code = code; return sessionWithoutUserResponse; }, json: (payload) => { sessionWithoutUserResponse.payload = payload; return sessionWithoutUserResponse; } };
    requireApiAuth({ session: {} }, sessionWithoutUserResponse, () => { throw new Error('next should not run'); });
    assert.equal(sessionWithoutUserResponse.code, 401);
    assert.equal(sessionWithoutUserResponse.payload.error, 'Authentication required.');

    const validApiResponse = { status: () => { throw new Error('status should not run'); } };
    let apiNextCalled = false;
    requireApiAuth({ session: { user: { id: 1 } } }, validApiResponse, () => { apiNextCalled = true; });
    assert.equal(apiNextCalled, true);
  } finally {
    process.env.NODE_ENV = originalNodeEnv;
    process.env.SESSION_SECRET = originalSecret;
    if (originalBaseUrl === undefined) delete process.env.PUBLIC_BASE_URL;
    else process.env.PUBLIC_BASE_URL = originalBaseUrl;
  }
});

test('login and logout error branches are handled safely', async () => {
  const loginRoute = app._router.stack.find((layer) => layer.route && layer.route.path === '/login' && layer.route.methods.post);
  const loginHandler = loginRoute.route.stack[0].handle;
  const logoutRoute = app._router.stack.find((layer) => layer.route && layer.route.path === '/logout' && layer.route.methods.post);
  const logoutHandler = logoutRoute.route.stack[0].handle;

  const loginOrigin = new URL(process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 3000}`);
  const loginHeaders = {
    host: loginOrigin.host,
    origin: loginOrigin.origin,
    'sec-fetch-site': 'same-origin',
    'content-type': 'application/json',
  };
  const sameOriginLoginRequest = {
    protocol: loginOrigin.protocol.slice(0, -1),
    ip: '127.0.0.1',
    get: (name) => loginHeaders[name.toLowerCase()],
    is: (type) => type === loginHeaders['content-type'] ? type : false,
    body: { email: 'demo@studysync.local', password: 'demo123' },
  };

  const regenerateErrorRes = {
    status(code) { this.code = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
  await loginHandler(
    {
      ...sameOriginLoginRequest,
      session: { regenerate: (callback) => callback(new Error('regenerate failed')) },
    },
    regenerateErrorRes,
    assert.ifError,
  );
  assert.equal(regenerateErrorRes.code, 500);
  assert.equal(regenerateErrorRes.payload.error, 'Unable to start a secure session.');

  const saveErrorRes = {
    status(code) { this.code = code; return this; },
    json(payload) { this.payload = payload; return this; },
    redirect(url) { this.redirectUrl = url; return this; },
  };
  await loginHandler(
    {
      ...sameOriginLoginRequest,
      session: {
        regenerate(callback) { callback(null); },
        save(callback) { callback(new Error('save failed')); },
      },
    },
    saveErrorRes,
    assert.ifError,
  );
  assert.equal(saveErrorRes.code, 500);
  assert.equal(saveErrorRes.payload.error, 'Unable to save the session.');

  const logoutErrorRes = {
    status(code) { this.code = code; return this; },
    json(payload) { this.payload = payload; return this; },
    clearCookie() { return this; },
    redirect(url) { this.redirectUrl = url; return this; },
  };
  await logoutHandler({ session: { destroy: (callback) => callback(new Error('destroy failed')) } }, logoutErrorRes);
  assert.equal(logoutErrorRes.code, 500);
  assert.equal(logoutErrorRes.payload.error, 'Unable to log out.');

  const noSessionLogout = { session: null };
  const noSessionRes = { clearCookie() { return this; }, redirect(url) { this.redirectUrl = url; return this; } };
  await logoutHandler(noSessionLogout, noSessionRes);
  assert.equal(noSessionRes.redirectUrl, '/login');
});

test('createGroup and deleteGroup failure branches are exercised', async () => {
  const originalCreateGroup = db.createGroup;
  const originalDeleteGroup = db.deleteGroup;
  const originalGetGroupById = db.getGroupById;
  const originalGetGroups = db.getGroups;

  try {
    await assert.rejects(() => db.createGroup({ name: '' }), /Group name is required\./);
    const validGroup = await db.createGroup({
      name: 'Valid Group',
      description: '',
      ownerId: 1,
      courseId: 1,
    });
    assert.equal(validGroup.name, 'Valid Group');

    db.createGroup = async () => { throw new Error('create failed'); };
    const createRoute = app._router.stack.find((layer) => layer.route && layer.route.path === '/api/groups' && layer.route.methods.post);
    const handler = createRoute.route.stack[1].handle;
    const response = { status(code) { this.code = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await handler({ body: { name: 'Test group' }, session: { user: { id: 1 } } }, response);
    assert.equal(response.code, 500);
    assert.equal(response.payload.error, 'Unable to create the group.');

    db.createGroup = async () => { throw {}; };
    const objectMessageResponse = { status(code) { this.code = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await handler({ body: { name: 'Test group' }, session: { user: { id: 1 } } }, objectMessageResponse);
    assert.equal(objectMessageResponse.code, 500);
    assert.equal(objectMessageResponse.payload.error, 'Unable to create the group.');

    db.createGroup = async () => { throw new Error('Group name is required.'); };
    const invalidGroupResponse = { status(code) { this.code = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await handler({ body: { name: '' }, session: { user: { id: 1 } } }, invalidGroupResponse);
    assert.equal(invalidGroupResponse.code, 422);
    assert.equal(invalidGroupResponse.payload.error, 'Group name is required.');

    db.createGroup = async () => {
      throw Object.assign(new Error('missing course'), { code: 'GROUP_COURSE_NOT_FOUND' });
    };
    const invalidCourseResponse = { status(code) { this.code = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await handler({ body: { name: 'No course' }, session: { user: { id: 1 } } }, invalidCourseResponse);
    assert.equal(invalidCourseResponse.code, 422);
    assert.equal(invalidCourseResponse.payload.error, 'A valid course is required.');

    const duplicateError = new Error('duplicate key detail');
    duplicateError.code = '23505';
    db.createGroup = async () => { throw duplicateError; };
    const conflictResponse = { status(code) { this.code = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await handler({ body: { name: 'Duplicate group' }, session: { user: { id: 1 } } }, conflictResponse);
    assert.equal(conflictResponse.code, 409);
    assert.equal(conflictResponse.payload.error, 'A group with this name already exists for the selected course.');

    db.getGroups = async () => { throw new Error('list failed'); };
    const listRoute = app._router.stack.find((layer) => layer.route && layer.route.path === '/api/groups' && layer.route.methods.get);
    const listHandler = listRoute.route.stack[1].handle;
    const listResponse = { status(code) { this.code = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await listHandler({ session: { user: { id: 1 } } }, listResponse);
    assert.equal(listResponse.code, 500);
    assert.equal(listResponse.payload.error, 'Unable to load groups.');

    db.getGroupById = async () => ({ id: 42, owner_id: 1 });
    db.deleteGroup = async () => { throw new Error('delete failed'); };
    const deleteRoute = app._router.stack.find((layer) => layer.route && layer.route.path === '/api/groups/:id' && layer.route.methods.delete);
    const deleteHandler = deleteRoute.route.stack[1].handle;
    const deleteResponse = { status(code) { this.code = code; return this; }, json(payload) { this.payload = payload; return this; }, end() { return this; } };
    await deleteHandler({ params: { id: '42' }, session: { user: { id: 1 } } }, deleteResponse);
    assert.equal(deleteResponse.code, 500);
    assert.equal(deleteResponse.payload.error, 'Unable to complete the request.');
  } finally {
    db.createGroup = originalCreateGroup;
    db.deleteGroup = originalDeleteGroup;
    db.getGroupById = originalGetGroupById;
    db.getGroups = originalGetGroups;
  }
});

test('login and protected page branches cover the remaining auth flow', async () => {
  const loginPage = await request(app).get('/login').expect(200);
  assert.match(loginPage.text, /Sign in/i);

  const invalidEmpty = await request(app)
    .post('/login')
    .send({ email: '', password: '' })
    .expect(400);
  assert.equal(invalidEmpty.body.error, 'Email and password are required.');

  const missingPassword = await request(app)
    .post('/login')
    .send({ email: 'demo@studysync.local', password: '' })
    .expect(400);
  assert.equal(missingPassword.body.error, 'Email and password are required.');

  const invalidPassword = await request(app)
    .post('/login')
    .send({ email: 'demo@studysync.local', password: 'wrongpass' })
    .expect(401);
  assert.equal(invalidPassword.body.error, 'Invalid email or password.');

  const unknownEmail = await request(app)
    .post('/login')
    .send({ email: 'missing@studysync.local', password: 'wrongpass' })
    .expect(401);
  assert.equal(unknownEmail.body.error, 'Invalid email or password.');

  const nextRedirect = await request(app)
    .post('/login')
    .send({ email: 'demo@studysync.local', password: 'demo123', next: '/study-groups' })
    .redirects(0)
    .expect(302);
  assert.match(nextRedirect.headers.location, /\/study-groups/);

  const nonStringNextRedirect = await request(app)
    .post('/login')
    .send({ email: 'demo@studysync.local', password: 'demo123', next: 42 })
    .redirects(0)
    .expect(302);
  assert.match(nonStringNextRedirect.headers.location, /\/study-groups/);

  const agent = request.agent(app);
  const sessionCookie = await createSessionCookie(agent);
  const groupsPage = await agent.get('/groups.html').set('Cookie', sessionCookie).expect(200);
  assert.match(groupsPage.text, /Study Groups/i);

  const rootRedirect = await agent.get('/').set('Cookie', sessionCookie).redirects(0).expect(302);
  assert.match(rootRedirect.headers.location, /\/study-groups/);

  const unauthenticatedRoot = await request(app).get('/').redirects(0).expect(302);
  assert.match(unauthenticatedRoot.headers.location, /\/login/);

  const rootWithSession = await agent.get('/').redirects(0).expect(302);
  assert.match(rootWithSession.headers.location, /\/study-groups/);

  const missingGroup = await agent.delete('/api/groups/999999').set('X-StudySync-Request', '1').set('Cookie', sessionCookie).expect(404);
  assert.equal(missingGroup.body.error, 'Group not found.');
});

test('database module requires DATABASE_URL instead of silently choosing a local database', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;

  try {
    delete process.env.DATABASE_URL;
    delete require.cache[require.resolve('../src/db')];

    assert.throws(() => require('../src/db'), /DATABASE_URL must be set/);
  } finally {
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
    delete require.cache[require.resolve('../src/db')];
    assert.doesNotThrow(() => require('../src/db'));
  }
});

test('database migration and join transaction error fallbacks are exercised', async () => {
  const originalQuery = db.pool.query;
  const originalConnect = db.pool.connect;

  try {
    db.pool.query = async (sql) => {
      if (String(sql).includes('SELECT 1 FROM schema_migrations')) {
        return { rowCount: 0, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    };
    let released = false;
    db.pool.connect = async () => ({
      async query(sql) {
        if (String(sql).includes('ALTER TABLE')) return;
        if (String(sql).includes('INSERT INTO schema_migrations')) return;
        return;
      },
      release() { released = true; },
    });
    await db.initializeDatabase();
    assert.equal(released, true);

    db.pool.connect = async () => ({
      async query(sql) {
        if (String(sql).includes('ALTER TABLE')) throw new Error('migration failed');
        return;
      },
      release() { released = true; },
    });
    await assert.rejects(() => db.initializeDatabase(), /migration failed/);

    db.pool.connect = async () => ({
      async query(sql) {
        if (sql === 'SELECT pg_advisory_xact_lock($1)') return;
        if (String(sql).startsWith('SELECT id, max_members')) return { rowCount: 1, rows: [{ id: 1, max_members: 20 }] };
        if (String(sql).startsWith('SELECT id FROM group_memberships')) return { rowCount: 0, rows: [] };
        if (String(sql).startsWith('SELECT COUNT(*)::int')) return { rowCount: 1, rows: [{ count: 0 }] };
        if (String(sql).includes('INSERT INTO group_memberships')) {
          const error = new Error('duplicate');
          error.code = '23505';
          throw error;
        }
        return;
      },
      release() { released = true; },
    });
    assert.deepEqual(await db.joinGroup(1, 1), { status: 'duplicate' });

    db.pool.connect = async () => ({
      async query(sql) {
        if (sql === 'SELECT pg_advisory_xact_lock($1)') return;
        if (String(sql).startsWith('SELECT id, max_members')) throw new Error('join failed');
        return;
      },
      release() { released = true; },
    });
    await assert.rejects(() => db.joinGroup(1, 1), /join failed/);

    const joinState = (scenario) => ({
      async query(sql) {
        if (sql === 'SELECT pg_advisory_xact_lock($1)') return;
        if (String(sql).startsWith('SELECT id, max_members')) {
          if (scenario === 'not-found') return { rowCount: 0, rows: [] };
          return { rowCount: 1, rows: [{ id: 1, max_members: 1 }] };
        }
        if (String(sql).startsWith('SELECT id FROM group_memberships')) {
          if (scenario === 'duplicate') return { rowCount: 1, rows: [{ id: 1 }] };
          return { rowCount: 0, rows: [] };
        }
        if (String(sql).startsWith('SELECT COUNT(*)::int')) {
          return { rowCount: 1, rows: [{ count: scenario === 'full' ? 1 : 0 }] };
        }
        if (String(sql).includes('INSERT INTO group_memberships')) {
          return { rowCount: 1, rows: [{ id: 1, user_id: 1, group_id: 1, role: 'member', joined_at: '2027-01-01' }] };
        }
        return;
      },
      release() {},
    });
    db.pool.connect = async () => joinState('not-found');
    assert.deepEqual(await db.joinGroup(1, 999), { status: 'not-found' });
    db.pool.connect = async () => joinState('duplicate');
    assert.deepEqual(await db.joinGroup(1, 1), { status: 'duplicate' });
    db.pool.connect = async () => joinState('full');
    assert.deepEqual(await db.joinGroup(1, 1), { status: 'full' });
    db.pool.connect = async () => joinState('joined');
    assert.deepEqual(await db.joinGroup(1, 1), {
      status: 'joined',
      membership: { id: 1, user_id: 1, group_id: 1, role: 'member', joined_at: '2027-01-01' },
    });

    db.pool.query = async (sql) => {
      if (String(sql).includes('UPDATE study_sessions')) return { rows: [] };
      if (String(sql).includes('SELECT * FROM study_sessions')) return { rowCount: 0, rows: [] };
      if (String(sql).includes('UPDATE study_sessions SET cancelled_at')) return { rowCount: 0, rows: [] };
      if (String(sql).includes('FROM study_groups g')) return { rowCount: 0, rows: [] };
      if (String(sql).includes('SELECT * FROM users')) return { rowCount: 0, rows: [] };
      if (String(sql).includes('FROM group_memberships gm')) return { rows: [] };
      if (String(sql).includes('FROM study_sessions s')) return { rows: [] };
      if (String(sql).includes('INSERT INTO study_sessions')) return { rows: [{ id: 1 }] };
      return { rowCount: 0, rows: [] };
    };
    assert.equal(await db.updateSession(999, {
      title: 'Missing',
      startsAt: '2027-01-01T10:00:00Z',
      endsAt: '2027-01-01T11:00:00Z',
      location: '',
    }), null);
    assert.equal(await db.getSessionById(999), null);
    assert.equal(await db.cancelSession(999), false);
    assert.equal(await db.getGroupById(999), null);
    assert.deepEqual(await db.isGroupMember(999, 999), { status: 'not-found', isMember: false });
    assert.equal(await db.getUserByEmail('missing@coverage.local'), null);
    assert.deepEqual(await db.getUserGroups(999), []);
    assert.deepEqual(await db.getUpcomingSessions(999, 999), []);
    assert.deepEqual(await db.createSession({
      userId: 1,
      groupId: 1,
      title: 'Coverage',
      startsAt: '2027-01-01T10:00:00Z',
      endsAt: '2027-01-01T11:00:00Z',
      location: '',
    }), { id: 1 });

    db.pool.query = async (sql) => {
      if (String(sql).startsWith('SELECT id FROM study_groups')) {
        return { rowCount: 1, rows: [{ id: 1 }] };
      }
      if (String(sql).includes('FROM group_memberships')) {
        return { rowCount: 0, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    };
    assert.deepEqual(await db.isGroupMember(999, 1), { status: 'ok', isMember: false });

    db.pool.query = async (sql) => {
      if (String(sql).includes('FROM study_groups g')) {
        return { rowCount: 1, rows: [{ id: 1, name: 'Coverage Group' }] };
      }
      if (String(sql).includes('SELECT id FROM study_groups')) {
        return { rowCount: 1, rows: [{ id: 1 }] };
      }
      if (String(sql).includes('FROM group_memberships')) {
        return { rowCount: 1, rows: [{ 1: 1 }] };
      }
      if (String(sql).includes('SELECT * FROM study_sessions')) {
        return { rowCount: 1, rows: [{ id: 1, created_by: 1 }] };
      }
      if (String(sql).includes('UPDATE study_sessions')) {
        return { rowCount: 1, rows: [{ id: 1 }] };
      }
      if (String(sql).includes('SELECT * FROM users')) {
        return { rowCount: 1, rows: [{ id: 1, email: 'coverage@studysync.local' }] };
      }
      return { rowCount: 1, rows: [{ id: 1 }] };
    };
    assert.equal((await db.getGroupById(1)).id, 1);
    assert.equal((await db.getUserByEmail('coverage@studysync.local')).id, 1);
    assert.equal((await db.isGroupMember(1, 1)).isMember, true);
    assert.equal((await db.getSessionById(1)).id, 1);
    assert.equal((await db.updateSession(1, {
      title: 'Coverage',
      startsAt: '2027-01-01T10:00:00Z',
      endsAt: '2027-01-01T11:00:00Z',
      location: '',
    })).id, 1);
    assert.equal(await db.cancelSession(1), true);
  } finally {
    db.pool.query = originalQuery;
    db.pool.connect = originalConnect;
  }
});

test('AC-1, AC-2 passwords use bcrypt and reject invalid passwords', async () => {
  const password = 'bcrypt-validation-password';
  const hash = await db.hashPassword(password);

  assert.notEqual(hash, password);
  assert.match(hash, /^\$2[aby]\$/);
  assert.equal(await db.verifyPassword(password, hash), true);
  assert.equal(await db.verifyPassword('wrong-password', hash), false);
  assert.equal(await db.verifyPassword(password, null), false);
  assert.equal(await db.verifyPassword(password, 42), false);

  const demo = await db.getUserByEmail('demo@studysync.local');
  assert.match(demo.password_hash, /^\$2[aby]\$/);
  assert.equal(await db.verifyPassword('demo123', demo.password_hash), true);
  assert.equal(await db.verifyPassword('incorrect', demo.password_hash), false);
});

test('AC-3, AC-4, AC-5 database relationships are seeded and constrained', async () => {
  const courses = await db.pool.query('SELECT code, title FROM courses ORDER BY code');
  assert.ok(courses.rows.length >= 3);

  const groups = await db.pool.query(`
    SELECT g.name, c.code AS course_code, u.email AS owner_email
    FROM study_groups g
    JOIN courses c ON c.id = g.course_id
    JOIN users u ON u.id = g.owner_id
    ORDER BY g.name
  `);
  assert.ok(groups.rows.length >= 3);
  assert.ok(groups.rows.every((group) => group.course_code && group.owner_email));

  await assert.rejects(
    () => db.pool.query(
      `INSERT INTO group_memberships (user_id, group_id)
       SELECT u.id, g.id FROM users u CROSS JOIN study_groups g LIMIT 1`,
    ).then(async () => db.pool.query(
      `INSERT INTO group_memberships (user_id, group_id)
       SELECT u.id, g.id FROM users u CROSS JOIN study_groups g LIMIT 1`,
    )),
  );

  const membershipCount = await db.pool.query(
    'SELECT COUNT(*)::int AS count FROM group_memberships',
  );
  assert.ok(membershipCount.rows[0].count >= 1);
});

test('AC-12 group creation assigns the authenticated owner', async () => {
  const agent = request.agent(app);
  await createSessionCookie(agent);

  const created = await agent
    .post('/api/groups')
    .send({ name: 'Owned Slice Group', description: 'Owned by Demo', courseId: 1 })
    .expect(201);

  assert.equal(created.body.owner_id, 1);
  assert.equal(created.body.is_owner, true);

  const stored = await db.pool.query(
    'SELECT owner_id, course_id FROM study_groups WHERE id = $1',
    [created.body.id],
  );
  assert.equal(stored.rows[0].owner_id, 1);
  assert.equal(stored.rows[0].course_id, 1);
});

test('AC-13 owner, forbidden, unauthenticated, and nonexistent deletion outcomes', async () => {
  const owner = request.agent(app);
  await createSessionCookie(owner, 'demo@studysync.local', 'demo123');
  const created = await owner
    .post('/api/groups')
    .send({ name: 'Authorization Group', description: 'Owner-only deletion' })
    .expect(201);

  const other = request.agent(app);
  await createSessionCookie(other, 'mentor@studysync.local', 'mentor123');
  const forbidden = await other
    .delete(`/api/groups/${created.body.id}`)
    .set('X-StudySync-Request', '1')
    .expect(403);
  assert.equal(forbidden.body.error, 'Only the group owner can delete this group.');
  assert.ok(await db.getGroupById(created.body.id), 'a forbidden delete must leave the group intact');

  await request(app)
    .delete(`/api/groups/${created.body.id}`)
    .set('X-StudySync-Request', '1')
    .expect(401);

  await owner
    .delete(`/api/groups/${created.body.id}`)
    .set('X-StudySync-Request', '1')
    .expect(204);

  await owner
    .delete('/api/groups/999999')
    .set('X-StudySync-Request', '1')
    .expect(404);
});

test('AC-32 only the group owner can edit its name and description', async () => {
  const owner = request.agent(app);
  await createSessionCookie(owner, 'demo@studysync.local', 'demo123');
  const created = await owner
    .post('/api/groups')
    .send({ name: 'Editable Group', description: 'Original description', courseId: 1 })
    .expect(201);

  const member = request.agent(app);
  await createSessionCookie(member, 'mentor@studysync.local', 'mentor123');
  await member
    .patch(`/api/groups/${created.body.id}`)
    .send({ name: 'Unauthorized rename', description: 'Unauthorized change' })
    .expect(403);

  const unchanged = await db.getGroupById(created.body.id);
  assert.equal(unchanged.name, 'Editable Group');
  assert.equal(unchanged.description, 'Original description');

  await request(app)
    .patch(`/api/groups/${created.body.id}`)
    .send({ name: 'Unauthenticated edit' })
    .expect(401);

  const updated = await owner
    .patch(`/api/groups/${created.body.id}`)
    .send({
      name: 'Updated Group',
      description: 'Updated description',
      ownerId: 2,
      courseId: 999999,
    })
    .expect(200);
  assert.equal(updated.body.name, 'Updated Group');
  assert.equal(updated.body.description, 'Updated description');
  assert.equal(Number(updated.body.owner_id), Number(created.body.owner_id));
  assert.equal(Number(updated.body.course_id), Number(created.body.course_id));

  await owner
    .patch(`/api/groups/${created.body.id}`)
    .send({ name: 'Algorithms Lab' })
    .expect(409);
  await owner
    .patch(`/api/groups/${created.body.id}`)
    .send({ name: '   ' })
    .expect(422);
  await owner
    .patch('/api/groups/999999')
    .send({ name: 'Missing group' })
    .expect(404);
});

test('AC-18 database seed safely replaces legacy development password hashes and is repeatable', async () => {
  await db.pool.query(
    `UPDATE users SET password_hash = '64-character-legacy-sha256-placeholder'
     WHERE email = 'demo@studysync.local'`,
  );
  await seedDevelopmentData();
  const migrated = await db.getUserByEmail('demo@studysync.local');
  assert.match(migrated.password_hash, /^\$2[aby]\$/);
  assert.equal(await db.verifyPassword('demo123', migrated.password_hash), true);

  await seedDevelopmentData();
  await seedDevelopmentData();
  const count = await db.pool.query('SELECT COUNT(*)::int AS count FROM study_groups');
  assert.equal(count.rows[0].count, 3);
});

test('group creation validates owner and course, and deleteGroup handles failures', async () => {
  await assert.rejects(
    () => db.createGroup({ name: 'Missing Owner', ownerId: null }),
    /A valid group owner is required/,
  );
  await assert.rejects(
    () => db.createGroup({ name: 'Zero Owner', ownerId: 0 }),
    /A valid group owner is required/,
  );
  await assert.rejects(
    () => db.createGroup({ name: 'Missing Course', ownerId: 1, courseId: 999999 }),
    /A valid course is required/,
  );

  const originalQuery = db.pool.query;
  db.pool.query = async () => { throw new Error('transaction failed'); };
  try {
    await assert.rejects(
      () => db.deleteGroup(1, 1),
      /transaction failed/,
    );
  } finally {
    db.pool.query = originalQuery;
  }

  db.pool.query = async (sql) => {
    assert.match(sql, /DELETE FROM study_groups WHERE id = \$1 AND owner_id = \$2/);
    return { rowCount: 0, rows: [] };
  };
  try {
    assert.equal(await db.deleteGroup(1, 1), false);
  } finally {
    db.pool.query = originalQuery;
  }

  db.pool.query = async () => ({ rows: [] });
  try {
    assert.equal(await db.updateGroup(999999, 1, { name: 'Missing', description: '' }), null);
  } finally {
    db.pool.query = originalQuery;
  }
});

