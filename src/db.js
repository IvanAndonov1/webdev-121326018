const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const { Client, Pool } = require('pg');
const { validateDatabaseUrl } = require('./config');

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL must be set to a PostgreSQL connection URL.');
}
if (process.env.NODE_ENV === 'production') validateDatabaseUrl(connectionString, 'production');
const pool = new Pool({ connectionString });

const BCRYPT_ROUNDS = 12;

// Older Google accounts can have their verified email stored as the display name.
const PUBLIC_USER_NAME_SQL = `CASE
  WHEN u.google_sub IS NOT NULL AND lower(btrim(u.name)) = lower(btrim(u.email)) THEN 'StudySync User'
  ELSE u.name
END`;

async function hashPassword(password) {
  return bcrypt.hash(String(password), BCRYPT_ROUNDS);
}

async function verifyPassword(password, hash) {
  if (!hash || typeof hash !== 'string') return false;
  return bcrypt.compare(String(password), hash);
}

async function initializeDatabase(targetPool = pool) {
  if (process.env.NODE_ENV !== 'test') return applySchema(targetPool);

  const errorMessage = 'Database initialization in tests requires a dedicated local test database.';
  const target = getAuthorizedTestTarget(targetPool);
  if (!target) throw new Error(errorMessage);
  if (targetPool === pool) return applySchema(pool);

  // An injected pool can contain clients opened before its options changed.
  // Validate the checked-out client and use it for every statement.
  const client = await targetPool.connect();
  try {
    if (!matchesDatabaseTarget(client.connectionParameters, target)) {
      throw new Error(errorMessage);
    }
    await applySchema(targetPool, client);
  } finally {
    client.release();
  }
}

async function applySchema(targetPool, pinnedClient) {
  const queryTarget = pinnedClient || targetPool;
  const schemaPath = path.join(__dirname, '..', 'db', 'schema.sql');
  const schema = fs.readFileSync(schemaPath, 'utf8');
  await queryTarget.query(schema);

  await queryTarget.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(255) PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const migrationsDir = path.join(__dirname, '..', 'db', 'migrations');
  const migrationFiles = fs.readdirSync(migrationsDir)
    .filter((name) => /^\d+.*\.sql$/.test(name))
    .sort();

  for (const name of migrationFiles) {
    const applied = await queryTarget.query(
      'SELECT 1 FROM schema_migrations WHERE name = $1',
      [name],
    );
    if (applied.rowCount > 0) continue;

    const client = pinnedClient || await targetPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(fs.readFileSync(path.join(migrationsDir, name), 'utf8'));
      await client.query(
        'INSERT INTO schema_migrations (name) VALUES ($1)',
        [name],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      if (!pinnedClient) client.release();
    }
  }
}

async function resetDatabase() {
  if (!getAuthorizedTestTarget(pool)) {
    throw new Error('Destructive database reset is only allowed for a dedicated test database.');
  }
  await pool.query('TRUNCATE TABLE study_sessions, group_memberships, study_groups, courses, users RESTART IDENTITY CASCADE');
}

const TEST_DATABASE_NAME = 'studysync_test';
const TEST_DATABASE_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const TEST_TARGET_PARAMETERS = new Set(['host', 'hostaddr', 'port', 'database', 'dbname', 'service']);

function matchesDatabaseTarget(actual, expected) {
  return actual?.host?.toLowerCase() === expected.host
    && actual.port === expected.port
    && actual.database === expected.database;
}

function readTestDatabaseTarget(databaseUrl) {
  if (process.env.NODE_ENV !== 'test') return null;
  try {
    const url = new URL(databaseUrl);
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const port = Number(url.port || 5432);
    const database = decodeURIComponent(url.pathname.slice(1));

    // The reserved database name and an explicit loopback URL select the
    // disposable test database. Names that merely contain "test" do not qualify.
    if (!['postgres:', 'postgresql:'].includes(url.protocol)
      || !TEST_DATABASE_HOSTS.has(host)
      || database !== TEST_DATABASE_NAME
      || port < 1 || port > 65535
      || [...url.searchParams.keys()].some((key) => TEST_TARGET_PARAMETERS.has(key.toLowerCase()))) {
      return null;
    }

    const target = { host, port, database };
    const { connectionParameters } = new Client({ connectionString: databaseUrl });
    return matchesDatabaseTarget(connectionParameters, target) ? target : null;
  } catch {
    return null;
  }
}

function getAuthorizedTestTarget(targetPool) {
  const target = readTestDatabaseTarget(connectionString);
  if (!target || !(targetPool instanceof Pool) || targetPool.Client !== Client
    || targetPool.options.connectionString !== connectionString) return null;
  try {
    const { connectionParameters } = new Client(targetPool.options);
    return matchesDatabaseTarget(connectionParameters, target) ? target : null;
  } catch {
    return null;
  }
}

function isDedicatedTestDatabaseName(databaseName, databaseUrl = connectionString) {
  return readTestDatabaseTarget(databaseUrl)?.database === databaseName && databaseName === TEST_DATABASE_NAME;
}

async function seedDevelopmentData() {
  const users = [
    ['demo@studysync.local', 'demo123', 'Demo User'],
    ['mentor@studysync.local', 'mentor123', 'Study Mentor']
  ];

  for (const [email, password, name] of users) {
    const hash = await hashPassword(password);
    const existing = await getUserByEmail(email);
    if (!existing) {
      await pool.query(
        `INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3)`,
        [email, hash, name],
      );
    } else if (!(await verifyPassword(password, existing.password_hash))) {
      await pool.query(
        `UPDATE users SET password_hash = $1, name = $2 WHERE email = $3`,
        [hash, name, email],
      );
    }
  }

  const courses = [
    ['CS101', 'Computer Science Foundations'],
    ['MATH201', 'Discrete Mathematics'],
    ['PROJ301', 'Software Project Practice'],
  ];
  for (const [code, title] of courses) {
    await pool.query(
      `INSERT INTO courses (code, title) VALUES ($1, $2) ON CONFLICT (code) DO NOTHING`,
      [code, title],
    );
  }

  const demo = await getUserByEmail('demo@studysync.local');
  const mentor = await getUserByEmail('mentor@studysync.local');
  const groups = [
    ['CS101', 'Algorithms Lab', 'Practice arrays, recursion and graphs together.', demo.id],
    ['MATH201', 'Exam Revision', 'Shared notes, flashcards, and challenge questions.', mentor.id],
    ['PROJ301', 'Project Planning', 'Coordinate the next sprint and deliverables.', demo.id],
  ];

  for (const [courseCode, name, description, ownerId] of groups) {
    const existing = await pool.query(
      `SELECT g.id
       FROM study_groups g
       JOIN courses c ON c.id = g.course_id
       WHERE c.code = $1 AND g.name = $2`,
      [courseCode, name],
    );
    if (existing.rowCount === 0) {
      await pool.query(
        `INSERT INTO study_groups (course_id, owner_id, name, description)
         VALUES (
           (SELECT id FROM courses WHERE code = $1),
           $4,
           $2,
           $3
         )`,
        [courseCode, name, description, ownerId],
      );
    }
  }

  await pool.query(
    `INSERT INTO group_memberships (user_id, group_id, role)
     SELECT u.id, g.id, 'member'
     FROM users u
     JOIN study_groups g ON g.owner_id = u.id
     ON CONFLICT (user_id, group_id) DO NOTHING`,
  );
}

async function getUserByEmail(email) {
  const result = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
  if (result.rows.length === 0) return null;
  return result.rows[0];
}

async function getUserById(userId) {
  const result = await pool.query('SELECT * FROM users WHERE id = $1', [userId]);
  return result.rows[0] || null;
}

async function getUserByGoogleSub(googleSub) {
  const result = await pool.query('SELECT * FROM users WHERE google_sub = $1', [googleSub]);
  return result.rows[0] || null;
}

async function getUsersByNormalizedEmail(email) {
  const result = await pool.query(
    'SELECT * FROM users WHERE lower(email) = $1 ORDER BY id',
    [email],
  );
  return result.rows;
}

async function attachGoogleSubject(userId, googleSub) {
  const result = await pool.query(
    `UPDATE users
     SET google_sub = $2
     WHERE id = $1 AND google_sub IS NULL
     RETURNING *`,
    [userId, googleSub],
  );
  return result.rows[0] || null;
}

async function createGoogleUser({ email, name, googleSub }) {
  const result = await pool.query(
    `INSERT INTO users (email, password_hash, name, google_sub)
     VALUES ($1, NULL, $2, $3)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [email, name, googleSub],
  );
  return result.rows[0] || null;
}

async function getGroups(userId) {
  const result = await pool.query(
    `SELECT g.id, g.name, g.description, g.created_at, g.course_id,
            g.owner_id, ${PUBLIC_USER_NAME_SQL} AS owner_name,
            c.code AS course_code, c.title AS course_title,
            g.max_members,
            (SELECT COUNT(*)::int FROM group_memberships WHERE group_id = g.id) AS member_count,
            EXISTS (
              SELECT 1 FROM group_memberships gm
              WHERE gm.group_id = g.id AND gm.user_id = $1
            ) AS is_member
     FROM study_groups g
     JOIN users u ON u.id = g.owner_id
     JOIN courses c ON c.id = g.course_id
     ORDER BY g.created_at DESC, g.id DESC`,
    [userId],
  );
  return result.rows;
}

async function getCourses() {
  const result = await pool.query(
    'SELECT id, code, title FROM courses ORDER BY code, id',
  );
  return result.rows;
}

async function createGroup({ name, description = '', ownerId, courseId }) {
  const cleanName = String(name || '').trim();
  const cleanDescription = String(description || '').trim();

  if (!cleanName) {
    throw new Error('Group name is required.');
  }

  if (!Number.isInteger(Number(ownerId)) || Number(ownerId) < 1) {
    throw new Error('A valid group owner is required.');
  }

  const courseResult = courseId
    ? await pool.query('SELECT id FROM courses WHERE id = $1', [courseId])
    : await pool.query('SELECT id FROM courses ORDER BY id LIMIT 1');
  const course = courseResult.rows[0];
  if (!course) {
    throw Object.assign(new Error('A valid course is required.'), { code: 'GROUP_COURSE_NOT_FOUND' });
  }

  const client = await pool.connect();
  let releaseError;
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `INSERT INTO study_groups (course_id, owner_id, name, description)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, description, created_at, course_id, owner_id`,
      [course.id, ownerId, cleanName.slice(0, 120), cleanDescription.slice(0, 500)],
    );

    await client.query(
      `INSERT INTO group_memberships (user_id, group_id, role)
       VALUES ($1, $2, 'owner')
       ON CONFLICT (user_id, group_id) DO NOTHING`,
      [ownerId, result.rows[0].id],
    );

    await client.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      releaseError = rollbackError;
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

async function deleteGroup(id, ownerId) {
  const deleted = await pool.query(
    'DELETE FROM study_groups WHERE id = $1 AND owner_id = $2 RETURNING id',
    [id, ownerId],
  );
  return deleted.rowCount > 0;
}

async function updateGroup(id, ownerId, { name, description }) {
  const updated = await pool.query(
    `UPDATE study_groups
     SET name = $3, description = $4
     WHERE id = $1 AND owner_id = $2
     RETURNING id, name, description, created_at, course_id, owner_id`,
    [id, ownerId, name, description],
  );
  return updated.rows[0] || null;
}

async function getGroupById(id) {
  const result = await pool.query(
    `SELECT g.*, ${PUBLIC_USER_NAME_SQL} AS owner_name, c.code AS course_code, c.title AS course_title
     FROM study_groups g
     JOIN users u ON u.id = g.owner_id
     JOIN courses c ON c.id = g.course_id
     WHERE g.id = $1`,
    [id],
  );
  if (result.rows.length === 0) return null;
  return result.rows[0];
}

async function joinGroup(userId, groupId) {
  const client = await pool.connect();
  let releaseError;
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [Number(groupId)]);
    const group = await client.query('SELECT id, max_members FROM study_groups WHERE id = $1', [groupId]);
    if (group.rowCount === 0) {
      await client.query('ROLLBACK');
      return { status: 'not-found' };
    }
    const existing = await client.query(
      'SELECT id FROM group_memberships WHERE user_id = $1 AND group_id = $2',
      [userId, groupId],
    );
    if (existing.rowCount > 0) {
      await client.query('ROLLBACK');
      return { status: 'duplicate' };
    }
    const count = await client.query(
      'SELECT COUNT(*)::int AS count FROM group_memberships WHERE group_id = $1',
      [groupId],
    );
    if (count.rows[0].count >= Number(group.rows[0].max_members)) {
      await client.query('ROLLBACK');
      return { status: 'full' };
    }
    const membership = await client.query(
      `INSERT INTO group_memberships (user_id, group_id, role)
       VALUES ($1, $2, 'member') RETURNING id, user_id, group_id, role, joined_at`,
      [userId, groupId],
    );
    await client.query('COMMIT');
    return { status: 'joined', membership: membership.rows[0] };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      releaseError = rollbackError;
    }
    if (!releaseError && error.code === '23505') {
      return { status: 'duplicate' };
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

async function getUserGroups(userId) {
  const result = await pool.query(
    `SELECT g.id, g.name, g.description, g.max_members, g.created_at,
            g.owner_id, ${PUBLIC_USER_NAME_SQL} AS owner_name, c.code AS course_code, c.title AS course_title,
            gm.role, gm.joined_at,
            (SELECT COUNT(*)::int FROM group_memberships WHERE group_id = g.id) AS member_count
     FROM group_memberships gm
     JOIN study_groups g ON g.id = gm.group_id
     JOIN users u ON u.id = g.owner_id
     JOIN courses c ON c.id = g.course_id
     WHERE gm.user_id = $1
     ORDER BY gm.joined_at DESC, g.id DESC`,
    [userId],
  );
  return result.rows;
}

async function isGroupMember(userId, groupId) {
  const group = await pool.query('SELECT id FROM study_groups WHERE id = $1', [groupId]);
  if (group.rowCount === 0) return { status: 'not-found', isMember: false };
  const membership = await pool.query(
    'SELECT 1 FROM group_memberships WHERE user_id = $1 AND group_id = $2',
    [userId, groupId],
  );
  return { status: 'ok', isMember: membership.rowCount > 0 };
}

async function createSession({ userId, groupId, title, startsAt, endsAt, location }) {
  const result = await pool.query(
    `INSERT INTO study_sessions (group_id, created_by, title, starts_at, ends_at, location)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, group_id, created_by, title, starts_at, ends_at, location, created_at, updated_at, cancelled_at`,
    [groupId, userId, title, startsAt, endsAt, location],
  );
  return result.rows[0];
}

async function getUpcomingSessions(groupId, userId) {
  const result = await pool.query(
    `SELECT s.id, s.group_id, s.created_by, s.title, s.starts_at, s.ends_at,
            s.location, s.created_at, s.updated_at, s.cancelled_at, ${PUBLIC_USER_NAME_SQL} AS creator_name,
            (s.created_by = $2) AS can_modify
     FROM study_sessions s
     JOIN users u ON u.id = s.created_by
     WHERE s.group_id = $1 AND s.cancelled_at IS NULL AND s.ends_at > NOW()
     ORDER BY s.starts_at ASC, s.id ASC`,
    [groupId, userId],
  );
  return result.rows;
}

async function getSessionById(sessionId) {
  const result = await pool.query(
    'SELECT * FROM study_sessions WHERE id = $1 AND cancelled_at IS NULL',
    [sessionId],
  );
  if (result.rows.length === 0) return null;
  return result.rows[0];
}

async function updateSession(sessionId, interval) {
  const result = await pool.query(
    `UPDATE study_sessions
     SET title = $2, starts_at = $3, ends_at = $4, location = $5, updated_at = NOW()
     WHERE id = $1 AND cancelled_at IS NULL
     RETURNING id, group_id, created_by, title, starts_at, ends_at, location, created_at, updated_at, cancelled_at`,
    [sessionId, interval.title, interval.startsAt, interval.endsAt, interval.location],
  );
  if (result.rows.length === 0) return null;
  return result.rows[0];
}

async function cancelSession(sessionId) {
  const result = await pool.query(
    `UPDATE study_sessions SET cancelled_at = NOW(), updated_at = NOW()
     WHERE id = $1 AND cancelled_at IS NULL RETURNING id`,
    [sessionId],
  );
  if (result.rowCount > 0) return true;
  return false;
}

module.exports = {
  pool,
  hashPassword,
  verifyPassword,
  initializeDatabase,
  resetDatabase,
  isDedicatedTestDatabaseName,
  seedDevelopmentData,
  getUserByEmail,
  getUserById,
  getUserByGoogleSub,
  getUsersByNormalizedEmail,
  attachGoogleSubject,
  createGoogleUser,
  getCourses,
  getGroups,
  createGroup,
  deleteGroup,
  updateGroup,
  getGroupById,
  joinGroup,
  getUserGroups,
  isGroupMember,
  createSession,
  getUpcomingSessions,
  getSessionById,
  updateSession,
  cancelSession,
  connectionString,
};
