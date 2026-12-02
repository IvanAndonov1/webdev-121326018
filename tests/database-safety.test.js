const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');

const safeUrl = 'postgresql://127.0.0.1:5432/studysync_test';
const conflictingHost = safeUrl + '?host=database.invalid';

function loadDb(t, connectionString, nodeEnv = 'test') {
  const previousEnvironment = process.env;
  process.env = { NODE_ENV: nodeEnv, DATABASE_URL: connectionString };
  t.after(() => { process.env = previousEnvironment; });
  const modulePath = require.resolve('../src/db');
  delete require.cache[modulePath];
  t.after(() => { delete require.cache[modulePath]; });
  return require(modulePath);
}

test('AUD-01 only the reserved local test database is eligible', (t) => {
  const db = loadDb(t, safeUrl);
  const cases = [
    ['reserved local database', 'studysync_test', safeUrl, true],
    ['nonlocal authority', 'studysync_test', 'postgresql://database.invalid/studysync_test', false],
    ['conflicting effective host', 'studysync_test', conflictingHost, false],
    ['conflicting effective port', 'studysync_test', safeUrl + '?port=6543', false],
    ['ambiguous database parameters', 'studysync_test', safeUrl + '?database=other&dbname=another', false],
    ['unreserved name containing test', 'latest_data', 'postgresql://127.0.0.1/latest_data', false],
  ];
  for (const [label, name, url, expected] of cases) {
    assert.equal(db.isDedicatedTestDatabaseName(name, url), expected, label);
  }
});

test('AUD-01 reset and initialization reject unsafe default targets before querying', async (t) => {
  const db = loadDb(t, conflictingHost);
  const query = t.mock.method(db.pool, 'query', async () => ({ rowCount: 1 }));
  const results = await Promise.allSettled([db.resetDatabase(), db.initializeDatabase()]);
  assert.equal(query.mock.callCount(), 0);
  for (const result of results) {
    assert.equal(result.status, 'rejected');
    assert.match(result.reason.message, /dedicated.*test database/);
  }
});

test('AUD-01 initialization checks the injected pool before issuing queries', async (t) => {
  const db = loadDb(t, safeUrl);
  const targets = [
    new Pool({ connectionString: 'postgresql://database.invalid/studysync_test' }),
    new Pool({ host: '127.0.0.1', port: 6543, database: 'studysync_test' }),
    new Pool({ host: '127.0.0.1', port: 5432, database: 'different_test' }),
    { query() {}, connect() {} },
  ];
  for (const target of targets) {
    const query = t.mock.method(target, 'query', async () => ({ rowCount: 1 }));
    const connect = t.mock.method(target, 'connect', async () => {
      assert.fail('unsafe target must be rejected before checkout');
    });
    const result = await Promise.allSettled([db.initializeDatabase(target)]);
    assert.equal(query.mock.callCount(), 0);
    assert.equal(connect.mock.callCount(), 0);
    assert.equal(result[0].status, 'rejected');
    assert.match(result[0].reason.message, /dedicated.*test database/);
  }
});

test('AUD-01 rejects an injected pool with unusable driver options before checkout', async (t) => {
  const db = loadDb(t, safeUrl);
  const target = new Pool({ connectionString: safeUrl, sslnegotiation: 'invalid' });
  const connect = t.mock.method(target, 'connect', async () => {
    assert.fail('invalid driver options must be rejected before checkout');
  });
  const query = t.mock.method(target, 'query', async () => {
    assert.fail('invalid driver options must be rejected before querying');
  });

  await assert.rejects(db.initializeDatabase(target), /dedicated local test database/);
  assert.equal(connect.mock.callCount(), 0);
  assert.equal(query.mock.callCount(), 0);
});

test('AUD-01 rejects a pool when its options resolve to a different target', async (t) => {
  const db = loadDb(t, safeUrl);
  const target = new Pool({ connectionString: safeUrl });
  let firstRead = true;
  Object.defineProperty(target.options, 'connectionString', {
    enumerable: true,
    get() {
      if (!firstRead) return 'postgresql://127.0.0.1:6543/studysync_test';
      firstRead = false;
      return safeUrl;
    },
  });
  const connect = t.mock.method(target, 'connect', async () => {
    assert.fail('effective target must match before checkout');
  });

  await assert.rejects(db.initializeDatabase(target), /dedicated local test database/);
  assert.equal(connect.mock.callCount(), 0);
});

test('AUD-01 releases a checked-out client whose effective target cannot be verified', async (t) => {
  const db = loadDb(t, safeUrl);
  const authorized = { host: '127.0.0.1', port: 5432, database: 'studysync_test' };
  for (const connectionParameters of [
    undefined,
    { ...authorized, host: undefined },
    { ...authorized, host: 'database.invalid' },
    { ...authorized, port: 6543 },
    { ...authorized, database: 'other_test' },
  ]) {
    const target = new Pool({ connectionString: safeUrl });
    const query = t.mock.fn();
    const release = t.mock.fn();
    const poolQuery = t.mock.method(target, 'query', async () => {
      assert.fail('migrations must not query an unverified target');
    });
    t.mock.method(target, 'connect', async () => ({ connectionParameters, query, release }));

    await assert.rejects(db.initializeDatabase(target), /dedicated local test database/);
    assert.equal(query.mock.callCount(), 0);
    assert.equal(poolQuery.mock.callCount(), 0);
    assert.equal(release.mock.callCount(), 1);
  }
});

test('AUD-01 rejects a driver port override when the local URL omits its port', (t) => {
  const db = loadDb(t, safeUrl);
  process.env.PGPORT = '6543';
  assert.equal(db.isDedicatedTestDatabaseName('studysync_test', 'postgresql://127.0.0.1/studysync_test'), false);
  assert.equal(db.isDedicatedTestDatabaseName('studysync_test', safeUrl), true);
  assert.equal(db.isDedicatedTestDatabaseName('studysync_test', 'postgresql://127.0.0.1:0/studysync_test'), false);
});

test('AUD-02 direct production database imports require verified TLS before constructing a pool', async (t) => {
  const productionUrl = 'postgresql://database.invalid/studysync';

  await t.test('rejects a URL without TLS at import', (check) => {
    assert.throws(() => loadDb(check, productionUrl, 'production'), /DATABASE_URL.*require TLS/);
  });
  await t.test('accepts verified TLS without connecting', (check) => {
    const verifiedUrl = productionUrl + '?sslmode=verify-full';
    const db = loadDb(check, verifiedUrl, 'production');
    assert.equal(db.pool.options.connectionString, verifiedUrl);
    assert.equal(db.pool.totalCount, 0);
  });
});
