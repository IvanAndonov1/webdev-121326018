const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const { initializeDatabaseUntilReady } = require('../server');

async function findAvailablePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) => {
    listener.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

test('database initialization retries after an outage and marks readiness only on success', async () => {
  const readiness = { initialized: false };
  let initializeAttempts = 0;
  let seedAttempts = 0;
  const originalError = console.error;
  const logs = [];
  console.error = (entry) => logs.push(entry);

  try {
    await initializeDatabaseUntilReady({
      initializeDatabase: async () => {
        initializeAttempts += 1;
        if (initializeAttempts === 1) {
          throw new Error('private database connection string must not be logged');
        }
      },
      seedDevelopmentData: async () => { seedAttempts += 1; },
      readiness,
      retryDelayMs: 0,
    });
  } finally {
    console.error = originalError;
  }

  assert.equal(initializeAttempts, 2);
  assert.equal(seedAttempts, 1);
  assert.equal(readiness.initialized, true);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /database_initialization_failed/);
  assert.doesNotMatch(logs[0], /private database connection string/);
});

test('server keeps health endpoint available when database initialization fails', async () => {
  const port = await findAvailablePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'development',
      PORT: String(port),
      DATABASE_URL: 'postgresql://health_test_user:health_test_password@127.0.0.1:1/unreachable_test',
      SESSION_SECRET: 'startup-test-session-secret-with-sufficient-length',
      PUBLIC_BASE_URL: `http://localhost:${port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });

  try {
    const deadline = Date.now() + 10000;
    let response;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        assert.fail(`server exited before health became available: ${output}`);
      }
      try {
        response = await fetch(`http://127.0.0.1:${port}/health`);
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }

    assert.ok(response, `server did not start listening: ${output}`);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { status: 'error', db: 'down' });
    assert.match(output, /StudySync listening on port/);
    assert.match(output, /database_initialization_failed/);
    assert.doesNotMatch(output, /health_test_user|health_test_password|unreachable_test/);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
    });
  }
});
