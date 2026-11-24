const db = require('../db');
const { ConflictError, NotFoundError } = require('../errors');

async function joinGroup(userId, groupId) {
  const result = await db.joinGroup(userId, groupId);
  if (result.status === 'not-found') throw new NotFoundError('Study group not found.');
  if (result.status === 'duplicate') throw new ConflictError('You are already a member of this study group.');
  if (result.status === 'full') throw new ConflictError('This study group is full.');
  return result.membership;
}

async function getUserGroups(userId) {
  return db.getUserGroups(userId);
}

async function isGroupMember(userId, groupId) {
  return db.isGroupMember(userId, groupId);
}

module.exports = { joinGroup, getUserGroups, isGroupMember };
