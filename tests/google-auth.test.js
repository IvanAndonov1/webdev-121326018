process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret-for-studysync-fallback';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5433/studysync_test';

const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const session = require('express-session');
const { createApp } = require('../src/app');
const db = require('../src/db');
const googleAuthService = require('../src/services/google-auth');

const CLIENT_ID = 'studysync-test-client-id';
const REDIRECT_URI = 'http://localhost:3000/auth/google/callback';

function createFakeGoogleClient(identity = {}) {
  const authRequests = [];
  const tokenRequests = [];
  const verificationRequests = [];
  let currentIdentity = identity;
  let exchangeError = null;
  let verificationError = null;
  let invalidNonce = false;

  const client = {
    generateAuthUrl(options) {
      authRequests.push(options);
      return `https://accounts.google.test/auth?state=${encodeURIComponent(options.state)}`;
    },
    async getToken(options) {
      tokenRequests.push(options);
      if (exchangeError) throw exchangeError;
      return { tokens: { id_token: 'fake-google-id-token' } };
    },
    async verifyIdToken(options) {
      verificationRequests.push(options);
      if (verificationError) throw verificationError;
      const authRequest = authRequests.at(-1);
      return {
        getPayload: () => ({
          ...currentIdentity,
          nonce: invalidNonce ? 'incorrect-nonce' : authRequest.nonce,
        }),
      };
    },
  };

  return {
    client,
    authRequests,
    tokenRequests,
    verificationRequests,
    setIdentity(identityValue) {
      currentIdentity = identityValue;
    },
    setExchangeError(error) {
      exchangeError = error;
    },
    setVerificationError(error) {
      verificationError = error;
    },
    setInvalidNonce(value) {
      invalidNonce = value;
    },
  };
}

function createOAuthApp(fake, sessionStore) {
  return createApp({
    googleOAuthClientFactory: () => ({
      client: fake.client,
      clientId: CLIENT_ID,
      redirectUri: REDIRECT_URI,
    }),
    sessionStore,
  });
}

function createInstrumentedStore({ failSetAt, failDestroy = false } = {}) {
  const store = new session.MemoryStore();
  const originalSet = store.set.bind(store);
  const originalDestroy = store.destroy.bind(store);
  let setCalls = 0;
  let nextFailureAt = failSetAt;
  store.set = (sessionId, value, callback) => {
    setCalls += 1;
    if (setCalls === nextFailureAt) return callback(new Error('test session store failure'));
    return originalSet(sessionId, value, callback);
  };
  store.destroy = (sessionId, callback) => {
    if (failDestroy) return callback(new Error('test session destroy failure'));
    return originalDestroy(sessionId, callback);
  };
  store.failSetAfter = (additionalCalls) => {
    nextFailureAt = setCalls + additionalCalls;
  };
  return store;
}

async function updateStoredSession(store, state, update) {
  const sessions = await new Promise((resolve, reject) => {
    store.all((error, result) => {
      if (error) reject(error);
      else resolve(result);
    });
  });
  const entry = Object.entries(sessions).find(([, value]) => value.googleOAuth?.state === state);
  assert.ok(entry, 'the OAuth state should be stored in the server-side session');
  const [sessionId, value] = entry;
  update(value);
  await new Promise((resolve, reject) => {
    store.set(sessionId, value, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function withDatabaseOverrides(overrides, run) {
  const originals = Object.fromEntries(
    Object.keys(overrides).map((name) => [name, db[name]]),
  );
  Object.assign(db, overrides);
  try {
    await run();
  } finally {
    Object.assign(db, originals);
  }
}

async function beginGoogleSignIn(agent, fake) {
  const response = await agent.get('/auth/google').redirects(0).expect(302);
  const parameters = fake.authRequests.at(-1);
  assert.ok(response.headers.location.startsWith('https://accounts.google.test/auth?'));
  return { state: parameters.state, parameters };
}

async function finishGoogleSignIn(agent, state, status = 302) {
  return agent
    .get('/auth/google/callback')
    .query({ code: 'fake-authorization-code', state })
    .redirects(0)
    .expect(status);
}

test.before(async () => {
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

test('AC-6 anonymous Google sign-in cannot link an existing local account by email alone', async () => {
  const localUser = await db.getUserByEmail('demo@studysync.local');
  const groupResult = await db.pool.query(
    'SELECT id FROM study_groups WHERE owner_id = $1 ORDER BY id LIMIT 1',
    [localUser.id],
  );
  const startsAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const endsAt = new Date(startsAt.valueOf() + 60 * 60 * 1000);
  const savedSession = await db.createSession({
    userId: localUser.id,
    groupId: groupResult.rows[0].id,
    title: 'Existing local study session',
    startsAt: startsAt.toISOString(),
    endsAt: endsAt.toISOString(),
    location: '',
  });
  const fake = createFakeGoogleClient({
    sub: 'google-sub-demo',
    email: 'DEMO@STUDYSYNC.LOCAL',
    email_verified: true,
    name: 'Google Demo',
  });
  const app = createOAuthApp(fake);
  const googleAgent = request.agent(app);
  const { state, parameters } = await beginGoogleSignIn(googleAgent, fake);

  assert.equal(parameters.code_challenge_method, 'S256');
  assert.equal(parameters.code_challenge.length, 43);
  assert.notEqual(parameters.code_challenge, state);
  assert.deepEqual(parameters.scope, ['openid', 'email', 'profile']);
  assert.ok(parameters.nonce);

  const callback = await finishGoogleSignIn(googleAgent, state, 403);
  assert.equal(callback.body.error, 'Sign in with your StudySync password before linking Google.');
  assert.equal(fake.tokenRequests[0].code, 'fake-authorization-code');
  assert.equal(fake.tokenRequests[0].redirect_uri, REDIRECT_URI);
  assert.equal(fake.tokenRequests[0].codeVerifier.length, 43);
  assert.equal(fake.verificationRequests[0].audience, CLIENT_ID);
  assert.equal(await db.getUserByGoogleSub('google-sub-demo'), null);
  assert.equal(
    (await db.pool.query('SELECT id FROM study_sessions WHERE id = $1', [savedSession.id])).rowCount,
    1,
  );
  await googleAgent.get('/api/groups').expect(401);
});

test('AC-6 a signed-in local account can link its verified Google identity and reuse it for Google sign-in', async () => {
  const localUser = await db.getUserByEmail('demo@studysync.local');
  const membershipRowsBefore = await db.pool.query(
    'SELECT group_id FROM group_memberships WHERE user_id = $1 ORDER BY group_id',
    [localUser.id],
  );
  const groupResult = await db.pool.query(
    'SELECT id FROM study_groups WHERE owner_id = $1 ORDER BY id LIMIT 1',
    [localUser.id],
  );
  const startsAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const savedSession = await db.createSession({
    userId: localUser.id,
    groupId: groupResult.rows[0].id,
    title: 'Linked-account study session',
    startsAt: startsAt.toISOString(),
    endsAt: new Date(startsAt.valueOf() + 60 * 60 * 1000).toISOString(),
    location: '',
  });
  const fake = createFakeGoogleClient({
    sub: 'linked-local-google-sub',
    email: 'DEMO@STUDYSYNC.LOCAL',
    email_verified: true,
  });
  const app = createOAuthApp(fake);
  const localAgent = request.agent(app);
  await localAgent
    .post('/login')
    .send({ email: localUser.email, password: 'demo123' })
    .redirects(0)
    .expect(302);

  const linkFlow = await beginGoogleSignIn(localAgent, fake);
  const linkResult = await finishGoogleSignIn(localAgent, linkFlow.state);
  assert.equal(linkResult.headers.location, '/study-groups');
  const googleUser = await db.getUserByGoogleSub('linked-local-google-sub');
  assert.equal(Number(googleUser.id), Number(localUser.id));
  assert.deepEqual(
    (await db.pool.query(
      'SELECT group_id FROM group_memberships WHERE user_id = $1 ORDER BY group_id',
      [localUser.id],
    )).rows,
    membershipRowsBefore.rows,
  );
  assert.equal(
    (await db.pool.query('SELECT id FROM study_sessions WHERE id = $1', [savedSession.id])).rowCount,
    1,
  );
  const localGroups = await localAgent.get('/api/groups').expect(200);

  const googleAgent = request.agent(app);
  const signInFlow = await beginGoogleSignIn(googleAgent, fake);
  await finishGoogleSignIn(googleAgent, signInFlow.state);
  const googleGroups = await googleAgent.get('/api/groups').expect(200);
  assert.deepEqual(googleGroups.body.map((group) => group.id).sort(), localGroups.body.map((group) => group.id).sort());
});

test('AC-6 unverified Google email is rejected without linking or creating a session', async () => {
  const fake = createFakeGoogleClient({
    sub: 'unverified-google-sub',
    email: 'demo@studysync.local',
    email_verified: false,
  });
  const agent = request.agent(createOAuthApp(fake));
  const { state } = await beginGoogleSignIn(agent, fake);

  const response = await finishGoogleSignIn(agent, state, 403);
  assert.equal(response.body.error, 'Google must verify the email address before sign-in.');
  assert.equal(await db.getUserByGoogleSub('unverified-google-sub'), null);
  await agent.get('/api/groups').expect(401);
});

test('AC-6 Google subject and email collisions cannot link two StudySync accounts', async () => {
  const demo = await db.getUserByEmail('demo@studysync.local');
  const mentor = await db.getUserByEmail('mentor@studysync.local');
  await db.pool.query('UPDATE users SET google_sub = $1 WHERE id = $2', ['already-linked-sub', demo.id]);

  const fake = createFakeGoogleClient({
    sub: 'already-linked-sub',
    email: mentor.email,
    email_verified: true,
  });
  const agent = request.agent(createOAuthApp(fake));
  const firstFlow = await beginGoogleSignIn(agent, fake);
  const subjectCollision = await finishGoogleSignIn(agent, firstFlow.state, 409);
  assert.equal(subjectCollision.body.error, 'The Google identity conflicts with an existing StudySync account.');

  fake.setIdentity({
    sub: 'different-google-sub',
    email: demo.email,
    email_verified: true,
  });
  const secondFlow = await beginGoogleSignIn(agent, fake);
  const emailCollision = await finishGoogleSignIn(agent, secondFlow.state, 403);
  assert.equal(emailCollision.body.error, 'Sign in with your StudySync password before linking Google.');
  assert.equal((await db.getUserByGoogleSub('already-linked-sub')).id, demo.id);
  assert.equal(await db.getUserByGoogleSub('different-google-sub'), null);
});

test("AC-6 an authenticated user cannot link a different user's verified Google identity", async () => {
  const fake = createFakeGoogleClient({
    sub: 'mentor-google-sub',
    email: 'mentor@studysync.local',
    email_verified: true,
  });
  const app = createOAuthApp(fake);
  const agent = request.agent(app);
  await agent
    .post('/login')
    .send({ email: 'demo@studysync.local', password: 'demo123' })
    .redirects(0)
    .expect(302);

  const { state } = await beginGoogleSignIn(agent, fake);
  const response = await finishGoogleSignIn(agent, state, 403);
  assert.equal(response.body.error, 'The verified Google email must match the signed-in account.');
  assert.equal(await db.getUserByGoogleSub('mentor-google-sub'), null);
  const groups = await agent.get('/api/groups').expect(200);
  assert.ok(groups.body.some((group) => group.name === 'Algorithms Lab'));
});

test('AC-6 Google state, PKCE, and nonce are single-use and expire safely', async () => {
  const fake = createFakeGoogleClient({
    sub: 'state-test-sub',
    email: 'state-test@example.test',
    email_verified: true,
  });
  const agent = request.agent(createOAuthApp(fake));
  const { state } = await beginGoogleSignIn(agent, fake);

  await agent
    .get('/auth/google/callback')
    .query({ code: 'fake-authorization-code', state: 'incorrect-state' })
    .expect(400);

  const success = await finishGoogleSignIn(agent, state);
  assert.equal(success.status, 302);
  const replay = await finishGoogleSignIn(agent, state, 400);
  assert.equal(replay.body.error, 'Google sign-in state is invalid or expired.');

  const secondAgent = request.agent(createOAuthApp(fake));
  const secondFlow = await beginGoogleSignIn(secondAgent, fake);
  const originalNow = Date.now;
  let currentTime = originalNow();
  Date.now = () => currentTime;
  try {
    currentTime += 11 * 60 * 1000;
    const expired = await finishGoogleSignIn(secondAgent, secondFlow.state, 400);
    assert.equal(expired.body.error, 'Google sign-in state is invalid or expired.');
  } finally {
    Date.now = originalNow;
  }
});

test('AC-6 provider denial, missing codes, token failures, and nonce mismatches fail safely', async () => {
  const fake = createFakeGoogleClient({
    sub: 'provider-error-sub',
    email: 'demo@studysync.local',
    email_verified: true,
  });
  const agent = request.agent(createOAuthApp(fake));

  const deniedFlow = await beginGoogleSignIn(agent, fake);
  const denied = await agent
    .get('/auth/google/callback')
    .query({ error: 'access_denied', state: deniedFlow.state })
    .expect(403);
  assert.equal(denied.body.error, 'Google sign-in was not completed.');

  const missingCodeFlow = await beginGoogleSignIn(agent, fake);
  const missingCode = await agent
    .get('/auth/google/callback')
    .query({ state: missingCodeFlow.state })
    .expect(400);
  assert.equal(missingCode.body.error, 'Google did not return an authorization code.');

  const exchangeFlow = await beginGoogleSignIn(agent, fake);
  fake.setExchangeError(new Error('provider connection failed'));
  const exchangeFailure = await finishGoogleSignIn(agent, exchangeFlow.state, 502);
  assert.equal(exchangeFailure.body.error, 'Unable to verify Google sign-in. Please try again.');
  fake.setExchangeError(null);

  const nonceFlow = await beginGoogleSignIn(agent, fake);
  fake.setInvalidNonce(true);
  const nonceFailure = await finishGoogleSignIn(agent, nonceFlow.state, 403);
  assert.equal(nonceFailure.body.error, 'Google identity verification failed.');
  assert.equal(await db.getUserByGoogleSub('provider-error-sub'), null);
});

test('OAuth routes fail closed for factory, redirect, and server-side session errors', async () => {
  const factoryFailure = createApp({ googleOAuthClientFactory: () => { throw new Error('private error'); } });
  const factoryResponse = await request(factoryFailure).get('/auth/google').expect(500);
  assert.equal(factoryResponse.body.error, 'Unable to start Google sign-in.');
  assert.doesNotMatch(JSON.stringify(factoryResponse.body), /private error/);

  const fake = createFakeGoogleClient();
  fake.client.generateAuthUrl = () => { throw new Error('provider URL error'); };
  const redirectResponse = await request(createOAuthApp(fake)).get('/auth/google').expect(500);
  assert.equal(redirectResponse.body.error, 'Unable to start Google sign-in.');

  const startStore = createInstrumentedStore({ failSetAt: 1 });
  const startResponse = await request(createOAuthApp(createFakeGoogleClient(), startStore))
    .get('/auth/google')
    .expect(500);
  assert.equal(startResponse.body.error, 'Unable to start Google sign-in.');

  const callbackStore = createInstrumentedStore({ failSetAt: 2 });
  const callbackFake = createFakeGoogleClient();
  const callbackAgent = request.agent(createOAuthApp(callbackFake, callbackStore));
  const callbackFlow = await beginGoogleSignIn(callbackAgent, callbackFake);
  const callbackSaveFailure = await finishGoogleSignIn(callbackAgent, callbackFlow.state, 500);
  assert.equal(callbackSaveFailure.body.error, 'Unable to complete Google sign-in.');
});

test('OAuth callbacks reject a changed account and recover from callback provider setup errors', async () => {
  const fake = createFakeGoogleClient({
    sub: 'changed-account-sub',
    email: 'demo@studysync.local',
    email_verified: true,
  });
  const store = new session.MemoryStore();
  const app = createOAuthApp(fake, store);
  const agent = request.agent(app);
  const flow = await beginGoogleSignIn(agent, fake);
  const mentor = await db.getUserByEmail('mentor@studysync.local');
  await updateStoredSession(store, flow.state, (saved) => {
    saved.user = { id: mentor.id, email: mentor.email, name: mentor.name };
  });
  const accountChanged = await finishGoogleSignIn(agent, flow.state, 403);
  assert.equal(accountChanged.body.error, 'The signed-in account changed during Google sign-in.');

  const localUser = await db.getUserByEmail('demo@studysync.local');
  const linkStore = new session.MemoryStore();
  const linkAgent = request.agent(createOAuthApp(fake, linkStore));
  await linkAgent
    .post('/login')
    .send({ email: localUser.email, password: 'demo123' })
    .redirects(0)
    .expect(302);
  const linkFlow = await beginGoogleSignIn(linkAgent, fake);
  await updateStoredSession(linkStore, linkFlow.state, (saved) => {
    saved.user = { id: mentor.id, email: mentor.email, name: mentor.name };
  });
  const wrongAccount = await finishGoogleSignIn(linkAgent, linkFlow.state, 403);
  assert.equal(wrongAccount.body.error, 'The signed-in account changed during Google sign-in.');

  let calls = 0;
  const setupFailureApp = createApp({
    googleOAuthClientFactory: () => {
      calls += 1;
      if (calls > 1) throw new Error('private callback setup error');
      return {
        client: fake.client,
        clientId: CLIENT_ID,
        redirectUri: REDIRECT_URI,
      };
    },
  });
  const setupAgent = request.agent(setupFailureApp);
  const setupFlow = await beginGoogleSignIn(setupAgent, fake);
  const setupFailure = await finishGoogleSignIn(setupAgent, setupFlow.state, 500);
  assert.equal(setupFailure.body.error, 'Unable to complete Google sign-in.');

  let configurationCalls = 0;
  const configurationFailureApp = createApp({
    googleOAuthClientFactory: () => {
      configurationCalls += 1;
      if (configurationCalls > 1) throw new googleAuthService.GoogleOAuthConfigurationError();
      return {
        client: fake.client,
        clientId: CLIENT_ID,
        redirectUri: REDIRECT_URI,
      };
    },
  });
  const configurationAgent = request.agent(configurationFailureApp);
  const configurationFlow = await beginGoogleSignIn(configurationAgent, fake);
  const configurationFailure = await finishGoogleSignIn(configurationAgent, configurationFlow.state, 503);
  assert.equal(configurationFailure.body.error, 'Google sign-in is not configured.');
});

test('OAuth authentication session regeneration and persistence errors are reported', async () => {
  const fake = createFakeGoogleClient({
    sub: 'session-error-sub',
    email: 'session-error@example.test',
    email_verified: true,
  });
  const regenerateStore = createInstrumentedStore({ failDestroy: true });
  const regenerateAgent = request.agent(createOAuthApp(fake, regenerateStore));
  const regenerateFlow = await beginGoogleSignIn(regenerateAgent, fake);
  const regenerateFailure = await finishGoogleSignIn(regenerateAgent, regenerateFlow.state, 500);
  assert.equal(regenerateFailure.body.error, 'Unable to save the authenticated session.');

  fake.setIdentity({
    sub: 'session-save-error-sub',
    email: 'demo@studysync.local',
    email_verified: true,
  });
  const saveStore = createInstrumentedStore();
  const saveAgent = request.agent(createOAuthApp(fake, saveStore));
  await saveAgent
    .post('/login')
    .send({ email: 'demo@studysync.local', password: 'demo123' })
    .redirects(0)
    .expect(302);
  const saveFlow = await beginGoogleSignIn(saveAgent, fake);
  saveStore.failSetAfter(2);
  const saveFailure = await finishGoogleSignIn(saveAgent, saveFlow.state, 500);
  assert.equal(saveFailure.body.error, 'Unable to save the authenticated session.');
});

test('AC-6 Google-only identities are created without an unsafe password login', async () => {
  const fake = createFakeGoogleClient({
    sub: 'new-google-only-sub',
    email: 'new.student@example.test',
    email_verified: true,
    name: 'New Student',
  });
  const app = createOAuthApp(fake);
  const agent = request.agent(app);
  const { state } = await beginGoogleSignIn(agent, fake);
  await finishGoogleSignIn(agent, state);

  const newUser = await db.getUserByGoogleSub('new-google-only-sub');
  assert.equal(newUser.email, 'new.student@example.test');
  assert.equal(newUser.password_hash, null);
  await request(app)
    .post('/login')
    .send({ email: 'new.student@example.test', password: 'any-password' })
    .expect(401);
  await agent.get('/api/groups').expect(200);
});

test('AC-6 Google identity validation and OAuth client configuration reject incomplete claims safely', async () => {
  const defaultOriginClient = googleAuthService.createGoogleOAuthClient({
    GOOGLE_CLIENT_ID: 'test-client-id',
    GOOGLE_CLIENT_SECRET: 'test-client-secret',
  });
  assert.equal(defaultOriginClient.redirectUri, 'http://localhost:3000/auth/google/callback');

  const defaultPortClient = googleAuthService.createGoogleOAuthClient({
    GOOGLE_CLIENT_ID: 'test-client-id',
    GOOGLE_CLIENT_SECRET: 'test-client-secret',
    PORT: '4321',
  });
  assert.equal(defaultPortClient.redirectUri, 'http://localhost:4321/auth/google/callback');

  const publicOriginClient = googleAuthService.createGoogleOAuthClient({
    GOOGLE_CLIENT_ID: 'test-client-id',
    GOOGLE_CLIENT_SECRET: 'test-client-secret',
    PUBLIC_BASE_URL: 'https://studysync.example.test/path',
  });
  assert.equal(publicOriginClient.redirectUri, 'https://studysync.example.test/auth/google/callback');
  assert.throws(
    () => googleAuthService.createGoogleOAuthClient({
      GOOGLE_CLIENT_ID: 'test-client-id',
      GOOGLE_CLIENT_SECRET: 'test-client-secret',
      PUBLIC_BASE_URL: 'ftp://studysync.example.test',
    }),
    /PUBLIC_BASE_URL/,
  );
  assert.throws(
    () => googleAuthService.createGoogleOAuthClient({
      GOOGLE_CLIENT_ID: 'test-client-id',
      GOOGLE_CLIENT_SECRET: '',
    }),
    /GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/,
  );
  assert.throws(
    () => googleAuthService.createGoogleOAuthClient({
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: 'test-client-secret',
    }),
    /GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/,
  );

  assert.throws(() => googleAuthService.normalizeGoogleIdentity(null), /Google must verify/);
  assert.throws(() => googleAuthService.normalizeGoogleIdentity('not-an-identity'), /Google must verify/);
  assert.throws(
    () => googleAuthService.normalizeGoogleIdentity({ email_verified: true, sub: '', email: '' }),
    /required account details/,
  );
  assert.throws(
    () => googleAuthService.normalizeGoogleIdentity({ email_verified: true, sub: 4, email: {} }),
    /required account details/,
  );
  assert.deepEqual(
    googleAuthService.normalizeGoogleIdentity({
      email_verified: true,
      sub: '  test-sub  ',
      email: '  Student@Example.test ',
      name: '  ',
    }),
    { googleSub: 'test-sub', email: 'student@example.test', name: 'student@example.test' },
  );
  assert.equal(
    googleAuthService.normalizeGoogleIdentity({
      email_verified: true,
      sub: 'long-name-sub',
      email: 'student@example.test',
      name: 'n'.repeat(300),
    }).name.length,
    255,
  );

  await assert.rejects(
    googleAuthService.verifyGoogleIdentity(
      { getToken: async () => ({ tokens: {} }) },
      { code: 'code', codeVerifier: 'verifier', nonce: 'nonce', clientId: CLIENT_ID, redirectUri: REDIRECT_URI },
    ),
    /did not provide a verifiable identity/,
  );
  await assert.rejects(
    googleAuthService.verifyGoogleIdentity(
      { getToken: async () => ({}) },
      { code: 'code', codeVerifier: 'verifier', nonce: 'nonce', clientId: CLIENT_ID, redirectUri: REDIRECT_URI },
    ),
    /did not provide a verifiable identity/,
  );
  await assert.rejects(
    googleAuthService.verifyGoogleIdentity({
      getToken: async () => ({ tokens: { id_token: 'fake-token' } }),
      verifyIdToken: async () => null,
    }, {
      code: 'code',
      codeVerifier: 'verifier',
      nonce: 'nonce',
      clientId: CLIENT_ID,
      redirectUri: REDIRECT_URI,
    }),
    /identity verification failed/,
  );

  const identity = { sub: 'verified-sub', email: 'student@example.test', email_verified: true, nonce: 'nonce' };
  const verified = await googleAuthService.verifyGoogleIdentity({
    getToken: async (options) => {
      assert.equal(options.codeVerifier, 'verifier');
      return { tokens: { id_token: 'fake-token' } };
    },
    verifyIdToken: async (options) => {
      assert.equal(options.audience, CLIENT_ID);
      return { getPayload: () => identity };
    },
  }, {
    code: 'code',
    codeVerifier: 'verifier',
    nonce: 'nonce',
    clientId: CLIENT_ID,
    redirectUri: REDIRECT_URI,
  });
  assert.equal(verified.sub, 'verified-sub');
});

test('AC-6 service-layer account resolution handles ambiguous records and concurrent linking outcomes', async () => {
  const demo = await db.getUserByEmail('demo@studysync.local');
  const mentor = await db.getUserByEmail('mentor@studysync.local');
  const identity = {
    sub: 'service-test-sub',
    email: 'demo@studysync.local',
    email_verified: true,
    name: 'Service Test',
  };

  assert.equal(await db.getUserById(999999), null);
  assert.equal(await db.getUserByGoogleSub('missing-sub'), null);
  assert.deepEqual(await db.getUsersByNormalizedEmail('missing@example.test'), []);
  assert.equal(await db.attachGoogleSubject(999999, 'missing-update-sub'), null);
  assert.equal(
    await db.createGoogleUser({
      email: demo.email,
      name: 'Duplicate',
      googleSub: 'duplicate-email-sub',
    }),
    null,
  );

  await db.pool.query(
    'INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3)',
    ['DEMO@STUDYSYNC.LOCAL', demo.password_hash, 'Duplicate Case Variant'],
  );
  await assert.rejects(
    googleAuthService.resolveGoogleAccount(identity),
    /Multiple StudySync accounts use this email/,
  );

  await db.pool.query('DELETE FROM users WHERE email = $1', ['DEMO@STUDYSYNC.LOCAL']);
  await db.pool.query('UPDATE users SET google_sub = $1 WHERE id = $2', ['service-linked-sub', demo.id]);
  await assert.rejects(
    googleAuthService.resolveGoogleAccount({
      ...identity,
      sub: 'service-linked-sub',
    }, mentor.id),
    /linked to a different user/,
  );
  await assert.rejects(
    googleAuthService.resolveGoogleAccount(identity, 'not-a-user-id'),
    /valid signed-in account/,
  );
  await assert.rejects(
    googleAuthService.resolveGoogleAccount(identity, 0),
    /valid signed-in account/,
  );
  await assert.rejects(
    googleAuthService.resolveGoogleAccount({ ...identity, email: 'missing@example.test' }, 999999),
    /signed-in account no longer exists/,
  );
  await assert.rejects(
    googleAuthService.resolveGoogleAccount({ ...identity, email: mentor.email }, demo.id),
    /verified Google email must match/,
  );
  await assert.rejects(
    googleAuthService.resolveGoogleAccount({ ...identity, sub: 'another-service-sub' }, demo.id),
    /already linked to a different Google account/,
  );

  const pendingUser = { id: 51, email: identity.email, name: 'Existing', google_sub: null };
  await withDatabaseOverrides({
    getUsersByNormalizedEmail: async () => [mentor],
    getUserByGoogleSub: async () => null,
    getUserById: async () => pendingUser,
  }, async () => {
    await assert.rejects(
      googleAuthService.resolveGoogleAccount(identity, pendingUser.id),
      /matches a different StudySync account/,
    );
  });

  const candidate = { id: 61, email: identity.email, name: 'Candidate', google_sub: null };
  await withDatabaseOverrides({
    getUsersByNormalizedEmail: async () => [candidate],
    getUserByGoogleSub: async () => null,
    getUserById: async () => candidate,
    attachGoogleSubject: async () => ({ ...candidate, google_sub: identity.sub }),
  }, async () => {
    const linked = await googleAuthService.resolveGoogleAccount(identity, candidate.id);
    assert.equal(linked.google_sub, identity.sub);
  });

  await withDatabaseOverrides({
    getUsersByNormalizedEmail: async () => [],
    getUserByGoogleSub: async () => null,
    getUserById: async () => candidate,
    attachGoogleSubject: async () => ({ ...candidate, google_sub: identity.sub }),
  }, async () => {
    const linked = await googleAuthService.resolveGoogleAccount(identity, candidate.id);
    assert.equal(linked.google_sub, identity.sub);
  });

  await withDatabaseOverrides({
    getUsersByNormalizedEmail: async () => [{ ...candidate, google_sub: identity.sub }],
    getUserByGoogleSub: async () => null,
    getUserById: async () => ({ ...candidate, google_sub: identity.sub }),
    attachGoogleSubject: async () => {
      assert.fail('an already-linked subject must not be updated');
    },
  }, async () => {
    const linked = await googleAuthService.resolveGoogleAccount(identity, candidate.id);
    assert.equal(linked.google_sub, identity.sub);
  });

  const linkedRace = { ...candidate, google_sub: identity.sub };
  let linkedRaceLookups = 0;
  let linkedRaceUserLookups = 0;
  await withDatabaseOverrides({
    getUsersByNormalizedEmail: async () => [candidate],
    getUserByGoogleSub: async () => {
      linkedRaceLookups += 1;
      return linkedRaceLookups === 1 ? null : linkedRace;
    },
    attachGoogleSubject: async () => null,
    getUserById: async () => {
      linkedRaceUserLookups += 1;
      return linkedRaceUserLookups === 1 ? candidate : linkedRace;
    },
  }, async () => {
    const linked = await googleAuthService.resolveGoogleAccount(identity, candidate.id);
    assert.equal(linked.id, candidate.id);
  });

  let competingLinkLookups = 0;
  await withDatabaseOverrides({
    getUsersByNormalizedEmail: async () => [candidate],
    getUserByGoogleSub: async () => {
      competingLinkLookups += 1;
      return competingLinkLookups === 1 ? null : { ...candidate, id: 62, google_sub: identity.sub };
    },
    attachGoogleSubject: async () => { throw Object.assign(new Error('duplicate subject'), { code: '23505' }); },
    getUserById: async () => candidate,
  }, async () => {
    await assert.rejects(
      googleAuthService.resolveGoogleAccount(identity, candidate.id),
      /linked to a different user/,
    );
  });

  let anonymousRaceLookups = 0;
  await withDatabaseOverrides({
    getUsersByNormalizedEmail: async () => [candidate],
    getUserByGoogleSub: async () => {
      anonymousRaceLookups += 1;
      return anonymousRaceLookups === 1 ? null : { ...candidate, id: 62, google_sub: identity.sub };
    },
    attachGoogleSubject: async () => null,
  }, async () => {
    await assert.rejects(
      googleAuthService.resolveGoogleAccount(identity),
      /Sign in with your StudySync password before linking Google/,
    );
  });
  assert.equal(anonymousRaceLookups, 1);

  await withDatabaseOverrides({
    getUsersByNormalizedEmail: async () => [candidate],
    getUserByGoogleSub: async () => null,
    attachGoogleSubject: async () => null,
    getUserById: async () => ({ ...candidate, google_sub: null }),
  }, async () => {
    await assert.rejects(
      googleAuthService.resolveGoogleAccount(identity, candidate.id),
      /account changed during Google sign-in/,
    );
  });

  await withDatabaseOverrides({
    getUsersByNormalizedEmail: async () => [candidate],
    getUserByGoogleSub: async () => null,
    getUserById: async () => candidate,
    attachGoogleSubject: async () => { throw Object.assign(new Error('database unavailable'), { code: '08006' }); },
  }, async () => {
    await assert.rejects(
      googleAuthService.resolveGoogleAccount(identity, candidate.id),
      /database unavailable/,
    );
  });

  await withDatabaseOverrides({
    getUsersByNormalizedEmail: async () => [candidate],
    getUserByGoogleSub: async () => null,
    attachGoogleSubject: async () => null,
    getUserById: async () => ({ ...candidate, google_sub: 'another-sub' }),
  }, async () => {
    await assert.rejects(
      googleAuthService.resolveGoogleAccount(identity, candidate.id),
      /linked to a different Google account/,
    );
  });

  let concurrentAccountLookups = 0;
  await withDatabaseOverrides({
    getUsersByNormalizedEmail: async () => [candidate],
    getUserByGoogleSub: async () => null,
    attachGoogleSubject: async () => null,
    getUserById: async () => {
      concurrentAccountLookups += 1;
      return concurrentAccountLookups === 1
        ? candidate
        : { ...candidate, google_sub: 'concurrent-other-sub' };
    },
  }, async () => {
    await assert.rejects(
      googleAuthService.resolveGoogleAccount(identity, candidate.id),
      /linked to a different Google account/,
    );
  });

  let accountLookups = 0;
  await withDatabaseOverrides({
    getUsersByNormalizedEmail: async () => [candidate],
    getUserByGoogleSub: async () => null,
    attachGoogleSubject: async () => null,
    getUserById: async () => {
      accountLookups += 1;
      return accountLookups === 1 ? candidate : null;
    },
  }, async () => {
    await assert.rejects(
      googleAuthService.resolveGoogleAccount(identity, candidate.id),
      /account changed during Google sign-in/,
    );
  });
});

test('AC-6 failed concurrent Google account creation resolves the winner or rejects collisions', async () => {
  const identity = {
    sub: 'creation-race-sub',
    email: 'race@example.test',
    email_verified: true,
    name: 'Race Winner',
  };
  const winner = { id: 81, email: identity.email, name: identity.name, google_sub: identity.sub };
  let emailLookups = 0;
  let subjectLookups = 0;

  await withDatabaseOverrides({
    getUsersByNormalizedEmail: async () => {
      emailLookups += 1;
      return emailLookups === 1 ? [] : [];
    },
    getUserByGoogleSub: async () => {
      subjectLookups += 1;
      return subjectLookups === 1 ? null : winner;
    },
    createGoogleUser: async () => null,
  }, async () => {
    const resolved = await googleAuthService.resolveGoogleAccount(identity);
    assert.equal(resolved.id, winner.id);
  });

  emailLookups = 0;
  subjectLookups = 0;
  await withDatabaseOverrides({
    getUsersByNormalizedEmail: async () => {
      emailLookups += 1;
      return emailLookups === 1 ? [] : [{ ...winner, id: 82, google_sub: 'other-sub' }];
    },
    getUserByGoogleSub: async () => {
      subjectLookups += 1;
      return subjectLookups === 1 ? null : winner;
    },
    createGoogleUser: async () => null,
  }, async () => {
    await assert.rejects(
      googleAuthService.resolveGoogleAccount(identity),
      /conflicts with an existing StudySync account/,
    );
  });

  emailLookups = 0;
  subjectLookups = 0;
  await withDatabaseOverrides({
    getUsersByNormalizedEmail: async () => {
      emailLookups += 1;
      return emailLookups === 1 ? [] : [{ ...winner }, { ...winner, id: 83 }];
    },
    getUserByGoogleSub: async () => {
      subjectLookups += 1;
      return subjectLookups === 1 ? null : null;
    },
    createGoogleUser: async () => null,
  }, async () => {
    await assert.rejects(
      googleAuthService.resolveGoogleAccount(identity),
      /Multiple StudySync accounts use this email/,
    );
  });

  emailLookups = 0;
  subjectLookups = 0;
  await withDatabaseOverrides({
    getUsersByNormalizedEmail: async () => {
      emailLookups += 1;
      return emailLookups === 1 ? [] : [];
    },
    getUserByGoogleSub: async () => {
      subjectLookups += 1;
      return subjectLookups === 1 ? null : null;
    },
    createGoogleUser: async () => null,
  }, async () => {
    await assert.rejects(
      googleAuthService.resolveGoogleAccount(identity),
      /account changed during Google sign-in/,
    );
  });

  emailLookups = 0;
  subjectLookups = 0;
  await withDatabaseOverrides({
    getUsersByNormalizedEmail: async () => {
      emailLookups += 1;
      return emailLookups === 1 ? [] : [winner];
    },
    getUserByGoogleSub: async () => {
      subjectLookups += 1;
      return subjectLookups === 1 ? null : null;
    },
    createGoogleUser: async () => null,
    attachGoogleSubject: async () => assert.fail('an anonymous login must not link an existing account'),
  }, async () => {
    await assert.rejects(
      googleAuthService.resolveGoogleAccount(identity),
      /Sign in with your StudySync password before linking Google/,
    );
  });
});

test('Google OAuth setup reports missing configuration without exposing values', async () => {
  const app = createApp({
    googleOAuthClientFactory: () => {
      throw new googleAuthService.GoogleOAuthConfigurationError();
    },
  });
  const response = await request(app).get('/auth/google').expect(503);
  assert.deepEqual(response.body, { error: 'Google sign-in is not configured.' });
  assert.throws(
    () => googleAuthService.createGoogleOAuthClient({ GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' }),
    /GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/,
  );
  assert.throws(
    () => googleAuthService.createGoogleOAuthClient({
      GOOGLE_CLIENT_ID: 'test-id',
      GOOGLE_CLIENT_SECRET: 'test-secret',
      PUBLIC_BASE_URL: 'not-a-url',
    }),
    /PUBLIC_BASE_URL/,
  );
});

test('production sessions use the migrated PostgreSQL store across app instances', async () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalPublicBaseUrl = process.env.PUBLIC_BASE_URL;
  const originalSessionSecret = process.env.SESSION_SECRET;
  let sessionId;

  try {
    process.env.NODE_ENV = 'production';
    process.env.PUBLIC_BASE_URL = 'https://studysync.example.test';
    process.env.SESSION_SECRET = 'test-production-session-secret-long-enough';

    const firstApp = createApp();
    const login = await request(firstApp)
      .post('/login')
      .set('X-Forwarded-Proto', 'https')
      .send({ email: 'demo@studysync.local', password: 'demo123' })
      .redirects(0)
      .expect(302);
    const sessionCookie = login.headers['set-cookie'][0].split(';')[0];
    assert.match(login.headers['set-cookie'][0], /;\s*Secure/i);
    sessionId = decodeURIComponent(sessionCookie.split('=')[1]).replace(/^s:/, '').split('.')[0];

    const persistedSession = await db.pool.query(
      `SELECT sess->'user'->>'email' AS email FROM session WHERE sid = $1`,
      [sessionId],
    );
    assert.equal(persistedSession.rows[0].email, 'demo@studysync.local');

    const secondApp = createApp();
    const groups = await request(secondApp)
      .get('/api/groups')
      .set('X-Forwarded-Proto', 'https')
      .set('Cookie', sessionCookie)
      .expect(200);
    assert.ok(groups.body.some((group) => group.name === 'Algorithms Lab'));
  } finally {
    if (sessionId) await db.pool.query('DELETE FROM session WHERE sid = $1', [sessionId]);
    process.env.NODE_ENV = originalNodeEnv;
    if (originalPublicBaseUrl === undefined) delete process.env.PUBLIC_BASE_URL;
    else process.env.PUBLIC_BASE_URL = originalPublicBaseUrl;
    if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = originalSessionSecret;
  }
});

test('AUD-16 legacy Google email-derived names are omitted from shared group and session data', async () => {
  const email = 'legacy-private@example.invalid';
  const owner = await db.createGoogleUser({ email, name: email.toUpperCase(), googleSub: 'synthetic-legacy-subject' });
  const reader = await db.getUserByEmail('mentor@studysync.local');
  const [course] = await db.getCourses();
  const group = await db.createGroup({ name: 'Legacy display privacy', ownerId: owner.id, courseId: course.id });
  await db.joinGroup(reader.id, group.id);
  const startsAt = new Date(Date.now() + 60_000).toISOString();
  const endsAt = new Date(Date.now() + 120_000).toISOString();
  await db.createSession({ userId: owner.id, groupId: group.id, title: 'Synthetic session', startsAt, endsAt, location: '' });

  assert.equal((await db.getGroups(reader.id)).find(({ id }) => id === group.id).owner_name, 'StudySync User');
  assert.equal((await db.getUserGroups(reader.id)).find(({ id }) => id === group.id).owner_name, 'StudySync User');
  assert.equal((await db.getUpcomingSessions(group.id, reader.id))[0].creator_name, 'StudySync User');
});
