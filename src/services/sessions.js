const db = require('../db');
const { ValidationError, NotFoundError, ForbiddenError, ConflictError } = require('../errors');

function parseInterval(input) {
  const title = String(input?.title || '').trim();
  const location = String(input?.location || '').trim();
  const starts = new Date(input?.startsAt);
  const ends = new Date(input?.endsAt);
  if (!title) throw new ValidationError('Session title is required.');
  if (Number.isNaN(starts.valueOf()) || Number.isNaN(ends.valueOf())) {
    throw new ValidationError('A valid start time and end time are required.');
  }
  if (ends <= starts) throw new ValidationError('Session end time must be later than start time.');
  return { title: title.slice(0, 160), location: location.slice(0, 255), startsAt: starts.toISOString(), endsAt: ends.toISOString() };
}

async function scheduleSession(userId, groupId, input) {
  const interval = parseInterval(input);
  const group = await db.getGroupById(groupId);
  if (!group) throw new NotFoundError('Study group not found.');
  if (Number(group.owner_id) !== Number(userId)) {
    throw new ForbiddenError('Only the group owner can schedule sessions.');
  }
  try {
    return await db.createSession({ userId, groupId, ...interval });
  } catch (error) {
    if (error.code === '23P01' || error.code === '23P02') {
      throw new ConflictError('This session overlaps another session in the same group.');
    }
    throw error;
  }
}

async function getUpcomingSessions(userId, groupId) {
  const group = await db.getGroupById(groupId);
  if (!group) throw new NotFoundError('Study group not found.');
  if (Number(group.owner_id) !== Number(userId)) {
    const membership = await db.isGroupMember(userId, groupId);
    if (!membership.isMember) throw new ForbiddenError('Only group members can view these sessions.');
  }
  return db.getUpcomingSessions(groupId, userId);
}

async function rescheduleSession(userId, sessionId, input) {
  const interval = parseInterval(input);
  const session = await db.getSessionById(sessionId);
  if (!session) throw new NotFoundError('Study session not found.');
  if (Number(session.created_by) !== Number(userId)) throw new ForbiddenError('Only the session creator can reschedule this session.');
  try {
    return await db.updateSession(sessionId, interval);
  } catch (error) {
    if (error.code === '23P01' || error.code === '23P02') {
      throw new ConflictError('This session overlaps another session in the same group.');
    }
    throw error;
  }
}

async function cancelSession(userId, sessionId) {
  const session = await db.getSessionById(sessionId);
  if (!session) throw new NotFoundError('Study session not found.');
  if (Number(session.created_by) !== Number(userId)) throw new ForbiddenError('Only the session creator can cancel this session.');
  return db.cancelSession(sessionId);
}

module.exports = { scheduleSession, getUpcomingSessions, rescheduleSession, cancelSession, parseInterval };
