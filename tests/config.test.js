const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const {
  loadConfig,
  validateDatabaseUrl,
  validatePort,
  validatePublicBaseUrl,
  validateSessionSecret,
} = require('../src/config');

const validEnvironment = {
  NODE_ENV: 'test',
  SESSION_SECRET: 'test-session-secret-for-configuration-tests',
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/studysync_test',
  PORT: '3000',
};

function startWithEnvironment(overrides) {
  return spawnSync(process.execPath, ['server.js'], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, ...validEnvironment, ...overrides },
  });
}

test('configuration accepts a valid test environment and uses safe development defaults', () => {
  assert.deepEqual(loadConfig(validEnvironment), {
    nodeEnv: 'test',
    sessionSecret: validEnvironment.SESSION_SECRET,
    port: 3000,
    databaseUrl: validEnvironment.DATABASE_URL,
    publicBaseUrl: 'http://localhost:3000',
  });
  assert.equal(validatePort(undefined), 3000);
  assert.equal(loadConfig({ ...validEnvironment, NODE_ENV: undefined }).nodeEnv, 'development');
  assert.throws(
    () => loadConfig({ ...validEnvironment, GOOGLE_CLIENT_ID: 'configured-client-id' }),
    /GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must both be set or both be left empty/,
  );
});

test('configuration names missing, malformed, and insecure database settings', () => {
  assert.throws(() => validateDatabaseUrl(undefined, 'development'), /DATABASE_URL/);
  assert.throws(() => validateDatabaseUrl('', 'development'), /DATABASE_URL/);
  assert.throws(() => validateDatabaseUrl('not-a-url', 'development'), /DATABASE_URL/);
  assert.throws(() => validateDatabaseUrl('https://db.example.test/app', 'development'), /DATABASE_URL/);
  assert.throws(() => validateDatabaseUrl('postgresql:///app', 'development'), /DATABASE_URL/);
  assert.throws(() => validateDatabaseUrl('postgresql://db.example.test/', 'development'), /DATABASE_URL/);
  for (const host of ['localhost', '127.0.0.2', '0.0.0.0', '[::1]', 'service.localhost']) {
    assert.throws(
      () => validateDatabaseUrl(`postgresql://user:password@${host}/app?sslmode=require`, 'production'),
      /DATABASE_URL.*local database/,
    );
  }
  assert.throws(
    () => validateDatabaseUrl('postgresql://user:password@db.example.test/app', 'production'),
    /DATABASE_URL.*require TLS/,
  );
  assert.equal(
    validateDatabaseUrl('postgresql://user:password@db.example.test/app?sslmode=require', 'production'),
    'postgresql://user:password@db.example.test/app?sslmode=require',
  );
});

test('configuration rejects missing, weak, and placeholder session secrets without echoing them', () => {
  for (const secret of [undefined, '', 'short-secret', 'replace-with-a-random-local-secret-of-at-least-32-characters']) {
    assert.throws(() => validateSessionSecret(secret), /SESSION_SECRET/);
  }
  assert.throws(() => validateSessionSecret(`${'a'.repeat(32)} `), /SESSION_SECRET/);
  assert.equal(validateSessionSecret(validEnvironment.SESSION_SECRET), validEnvironment.SESSION_SECRET);

  const result = startWithEnvironment({ SESSION_SECRET: '' });
  assert.equal(result.status, 1);
  assert.match(`${result.stdout}${result.stderr}`, /SESSION_SECRET/);
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, /test-session-secret-for-configuration-tests/);
});

test('startup rejects missing and malformed database configuration without exposing values', () => {
  const missing = startWithEnvironment({ DATABASE_URL: '' });
  assert.equal(missing.status, 1);
  assert.match(`${missing.stdout}${missing.stderr}`, /DATABASE_URL must be set/);

  const malformed = startWithEnvironment({ DATABASE_URL: 'not-a-database-url' });
  assert.equal(malformed.status, 1);
  assert.match(`${malformed.stdout}${malformed.stderr}`, /DATABASE_URL must be a valid PostgreSQL/);
  assert.doesNotMatch(`${malformed.stdout}${malformed.stderr}`, /not-a-database-url/);

  const productionWithoutTls = startWithEnvironment({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:password@db.example.test/app',
    PUBLIC_BASE_URL: 'https://studysync.example.test',
  });
  assert.equal(productionWithoutTls.status, 1);
  assert.match(`${productionWithoutTls.stdout}${productionWithoutTls.stderr}`, /DATABASE_URL must require TLS/);
  assert.doesNotMatch(`${productionWithoutTls.stdout}${productionWithoutTls.stderr}`, /password/);
});

test('test-mode database initialization refuses non-dedicated or malformed URLs before connecting', () => {
  const script = [
    "const db = require('./src/db');",
    "db.initializeDatabase().then(() => process.exit(2)).catch((error) => { console.log(error.message); process.exit(0); });",
  ].join(' ');
  for (const databaseUrl of [
    'postgresql://test:test@db.example.test/study_groups_prod',
    'not-a-database-url',
  ]) {
    const result = spawnSync(process.execPath, ['-e', script], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'test',
        DATABASE_URL: databaseUrl,
      },
    });
    assert.equal(result.status, 0);
    assert.match(
      `${result.stdout}${result.stderr}`,
      /Database initialization in tests requires a dedicated local test database/,
    );
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /study_groups_prod|not-a-database-url/);
  }
});

test('configuration validates environment, port, and public origin', () => {
  assert.throws(() => loadConfig({ ...validEnvironment, NODE_ENV: 'staging' }), /NODE_ENV/);
  for (const port of ['', '0', '65536', '3.5', 'not-a-port']) {
    assert.throws(() => validatePort(port), /PORT/);
  }
  assert.throws(() => validatePublicBaseUrl('not-a-url', 'development', 3000), /PUBLIC_BASE_URL/);
  assert.throws(() => validatePublicBaseUrl('ftp://example.test', 'development', 3000), /PUBLIC_BASE_URL/);
  assert.throws(
    () => validatePublicBaseUrl('https://user:password@example.test', 'development', 3000),
    /PUBLIC_BASE_URL/,
  );
  assert.throws(() => validatePublicBaseUrl('http://example.test', 'production', 3000), /PUBLIC_BASE_URL.*HTTPS/);
  assert.throws(() => validatePublicBaseUrl('', 'production', 3000), /PUBLIC_BASE_URL/);
  assert.equal(
    validatePublicBaseUrl('https://studysync.example.test/path', 'production', 3000),
    'https://studysync.example.test',
  );

  assert.deepEqual(loadConfig({
    ...validEnvironment,
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:password@db.example.test/app?sslmode=require',
    SESSION_SECRET: 'production-session-secret-for-config-tests',
    PUBLIC_BASE_URL: 'https://studysync.example.test',
    PORT: '8080',
  }), {
    nodeEnv: 'production',
    sessionSecret: 'production-session-secret-for-config-tests',
    port: 8080,
    databaseUrl: 'postgresql://user:password@db.example.test/app?sslmode=require',
    publicBaseUrl: 'https://studysync.example.test',
  });
});

test('AUD-02 rejects duplicate and contradictory production TLS settings', async (t) => {
  for (const query of [
    'sslmode=require&sslmode=require',
    'sslmode=verify-full&sslmode=disable',
    'sslmode=require&ssl=false',
    'sslmode=require&ssl=no-verify',
    'sslmode=require&sslnegotiation=postgres&sslnegotiation=direct',
  ]) {
    await t.test(query, () => {
      assert.throws(
        () => validateDatabaseUrl('postgresql://db.example.invalid/studysync?' + query, 'production'),
        /DATABASE_URL/,
      );
    });
  }
});

test('AUD-02 rejects production TLS without certificate or hostname verification', async (t) => {
  for (const query of ['sslmode=require&uselibpqcompat=true', 'sslmode=verify-ca&uselibpqcompat=true']) {
    await t.test(query, () => {
      assert.throws(
        () => validateDatabaseUrl('postgresql://db.example.invalid/studysync?' + query, 'production'),
        /DATABASE_URL/,
      );
    });
  }
});

test('AUD-02 preserves documented secure production URL formats', () => {
  for (const query of [
    'sslmode=require',
    'sslmode=require&channel_binding=require',
    'sslmode=verify-ca',
    'sslmode=verify-full',
    'sslmode=verify-full&uselibpqcompat=true',
  ]) {
    const url = 'postgresql://db.example.invalid/studysync?' + query;
    assert.equal(validateDatabaseUrl(url, 'production'), url);
  }
});

test('AUD-02 rejects a production URL with an effective local or socket host', () => {
  for (const host of ['127.0.0.1', '%2Ftmp']) {
    assert.throws(
      () => validateDatabaseUrl('postgresql://db.example.invalid/studysync?sslmode=verify-full&host=' + host, 'production'),
      /DATABASE_URL.*local database/,
    );
  }
});

test('AUD-02 rejects globally disabled certificate verification', () => {
  const priorSetting = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  try {
    assert.throws(
      () => validateDatabaseUrl('postgresql://db.example.invalid/studysync?sslmode=verify-full', 'production'),
      /DATABASE_URL.*certificate and hostname verification/,
    );
  } finally {
    if (priorSetting === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = priorSetting;
  }
});
