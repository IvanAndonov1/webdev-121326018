const db = require('../db');
const {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} = require('../errors');

async function createGroup(input) {
  const name = String(input.name || '').trim();
  if (!name) throw new ValidationError('Group name is required.');

  try {
    return await db.createGroup({ ...input, name });
  } catch (error) {
    if (error?.code === 'GROUP_COURSE_NOT_FOUND') {
      throw new ValidationError('A valid course is required.');
    }
    if (error?.code === '23505') {
      throw new ConflictError('A group with this name already exists for the selected course.');
    }
    throw error;
  }
}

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

async function deleteGroup(userId, groupId) {
  const group = await db.getGroupById(groupId);
  if (!group) throw new NotFoundError('Group not found.');
  if (Number(group.owner_id) !== Number(userId)) {
    throw new ForbiddenError('Only the group owner can delete this group.');
  }

  if (await db.deleteGroup(groupId, userId)) return;

  const currentGroup = await db.getGroupById(groupId);
  if (!currentGroup) throw new NotFoundError('Group not found.');
  if (Number(currentGroup.owner_id) !== Number(userId)) {
    throw new ForbiddenError('Only the group owner can delete this group.');
  }
  throw new ConflictError('The group changed before it could be deleted. Please retry.');
}

async function updateGroup(userId, groupId, input) {
  const group = await db.getGroupById(groupId);
  if (!group) throw new NotFoundError('Group not found.');
  if (Number(group.owner_id) !== Number(userId)) {
    throw new ForbiddenError('Only the group owner can edit this group.');
  }

  const name = String(input?.name === undefined ? group.name : input.name || '').trim();
  const description = String(
    input?.description === undefined ? group.description : input.description || '',
  ).trim();
  if (!name) throw new ValidationError('Group name is required.');

  try {
    const updated = await db.updateGroup(groupId, userId, {
      name: name.slice(0, 120),
      description: description.slice(0, 500),
    });
    if (updated) return updated;
  } catch (error) {
    if (error.code === '23505') {
      throw new ConflictError('A group with this name already exists for the selected course.');
    }
    throw error;
  }

  const currentGroup = await db.getGroupById(groupId);
  if (!currentGroup) throw new NotFoundError('Group not found.');
  if (Number(currentGroup.owner_id) !== Number(userId)) {
    throw new ForbiddenError('Only the group owner can edit this group.');
  }
  throw new ConflictError('The group changed before it could be updated. Please retry.');
}

module.exports = {
  createGroup,
  joinGroup,
  getUserGroups,
  isGroupMember,
  deleteGroup,
  updateGroup,
};
