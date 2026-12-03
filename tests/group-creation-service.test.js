const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://127.0.0.1:5432/studysync_test';

const db = require('../src/db');
const groups = require('../src/services/groups');
const { ValidationError, ConflictError } = require('../src/errors');

test('group creation validates its name and translates persistence errors at the service boundary', async (t) => {
  const persist = t.mock.method(db, 'createGroup', async (input) => ({ id: 1, ...input }));
  for (const name of ['', '   ']) {
    await assert.rejects(groups.createGroup({ name, ownerId: 1 }), {
      name: ValidationError.name, message: 'Group name is required.',
    });
  }
  assert.equal(persist.mock.callCount(), 0);

  const created = await groups.createGroup({ name: '  Study  ', ownerId: 1, courseId: 2 });
  assert.equal(created.name, 'Study');
  assert.equal(created.ownerId, 1);
  assert.equal(created.courseId, 2);

  for (const [code, ErrorType, message] of [
    ['GROUP_COURSE_NOT_FOUND', ValidationError, 'A valid course is required.'],
    ['23505', ConflictError, 'A group with this name already exists for the selected course.'],
  ]) {
    persist.mock.mockImplementation(async () => { throw Object.assign(new Error('private database detail'), { code }); });
    await assert.rejects(groups.createGroup({ name: 'Study', ownerId: 1 }), { name: ErrorType.name, message });
  }

  const unexpected = new Error('injected failure');
  persist.mock.mockImplementation(async () => { throw unexpected; });
  await assert.rejects(groups.createGroup({ name: 'Study', ownerId: 1 }), (error) => error === unexpected);
});
