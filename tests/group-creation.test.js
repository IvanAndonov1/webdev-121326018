const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');

test('R1 rolls back the group insert when owner membership creation fails', async (t) => {
  const membershipError = new Error('injected owner membership failure');
  const operations = [];
  const query = async (sql) => {
    if (sql.includes('FROM courses')) return { rows: [{ id: 1 }] };
    if (sql.includes('INSERT INTO study_groups')) {
      operations.push('insert group');
      return { rows: [{ id: 2 }] };
    }
    if (sql.includes('INSERT INTO group_memberships')) {
      operations.push('insert membership');
      throw membershipError;
    }
    operations.push(sql);
  };

  t.mock.method(db.pool, 'query', query);
  t.mock.method(db.pool, 'connect', async () => ({
    query,
    release: () => operations.push('release'),
  }));

  await assert.rejects(db.createGroup({ name: 'Atomic group', ownerId: 1 }), membershipError);
  assert.deepEqual(operations, ['BEGIN', 'insert group', 'insert membership', 'ROLLBACK', 'release']);
  assert.equal(db.pool.query.mock.calls.filter(({ arguments: [sql] }) => sql.includes('INSERT')).length, 0);
});
