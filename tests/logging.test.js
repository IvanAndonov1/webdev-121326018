const test = require('node:test');
const assert = require('node:assert/strict');
const { logUnexpectedError } = require('../src/logging');

test('unexpected error logs include diagnostic context without message or request data', () => {
  const originalError = console.error;
  const entries = [];
  console.error = (entry) => entries.push(entry);

  try {
    const error = new Error(
      'access_token=secret postgres://user:password@database.example/studysync',
    );
    error.code = 'ECONNREFUSED';
    logUnexpectedError(error, {
      req: {
        method: 'GET',
        route: { path: '/api/groups/:id' },
        body: { password: 'request-secret' },
      },
    });

    const context = JSON.parse(entries[0]);
    assert.equal(context.event, 'http_request_failed');
    assert.equal(context.name, 'Error');
    assert.equal(context.code, 'ECONNREFUSED');
    assert.equal(context.method, 'GET');
    assert.equal(context.route, '/api/groups/:id');
    assert.equal(typeof context.location, 'string');
    assert.doesNotMatch(entries[0], /access_token|secret|database\.example|request-secret/);

    const invalidContextError = new Error('do not log');
    invalidContextError.name = 'Unexpected error name with spaces';
    invalidContextError.code = 'unsafe code with spaces';
    logUnexpectedError(invalidContextError, {
      event: 'database_initialization_failed',
      req: { method: 'lowercase', route: null },
      retryAttempt: 2,
    });
    const fallbackContext = JSON.parse(entries[1]);
    assert.equal(fallbackContext.name, 'Error');
    assert.equal(fallbackContext.code, undefined);
    assert.equal(fallbackContext.method, 'UNKNOWN');
    assert.equal(fallbackContext.route, 'unmatched');
    assert.equal(fallbackContext.retryAttempt, 2);

    logUnexpectedError(null, { retryAttempt: 'not-an-attempt' });
    const minimalContext = JSON.parse(entries[2]);
    assert.equal(minimalContext.name, 'Error');
    assert.equal(minimalContext.location, undefined);
    assert.equal(minimalContext.retryAttempt, undefined);
  } finally {
    console.error = originalError;
  }
});
