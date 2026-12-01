process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5433/studysync_test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const db = require('../src/db');

const migrationDirectory = path.join(__dirname, '..', 'db', 'migrations');
const schemaSql = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const migrationSql = (name) => fs.readFileSync(path.join(migrationDirectory, name), 'utf8');
const appliedMigrationNames = ['001_init.sql', '002_study_sessions.sql', '003_google_accounts_and_sessions.sql'];

function assertDedicatedTestDatabase() {
  const databaseUrl = new URL(db.connectionString);
  const databaseName = decodeURIComponent(databaseUrl.pathname.slice(1));
  assert.equal(
    db.isDedicatedTestDatabaseName(databaseName, db.connectionString),
    true,
    'migration compatibility tests may only use the dedicated local test database',
  );
}

async function withTestSchema(schemaName, run) {
  assertDedicatedTestDatabase();
  await db.pool.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
  await db.pool.query(`CREATE SCHEMA "${schemaName}"`);
  const schemaPool = new Pool({
    connectionString: db.connectionString,
    options: `-c search_path=${schemaName},public`,
  });

  try {
    await run(schemaPool);
  } finally {
    await schemaPool.end();
    await db.pool.query(`DROP SCHEMA "${schemaName}" CASCADE`);
  }
}

test('database initialization remains available outside test mode', async () => {
  assertDedicatedTestDatabase();
  const originalEnvironment = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'development';
    await db.initializeDatabase();
  } finally {
    process.env.NODE_ENV = originalEnvironment;
  }
});

test('AC-33 fresh and Exercise 3 databases apply new migrations once without losing records', async () => {
  assertDedicatedTestDatabase();
  await db.pool.query('CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public');

  await withTestSchema('studysync_fresh_migration_test', async (freshPool) => {
    await db.initializeDatabase(freshPool);

    const migrations = await freshPool.query('SELECT name FROM schema_migrations ORDER BY name');
    assert.deepEqual(migrations.rows.map((row) => row.name), appliedMigrationNames);

    const oauthUser = await freshPool.query(
      `INSERT INTO users (email, password_hash, name, google_sub)
       VALUES ('google-only@fresh.test', NULL, 'Google User', 'google-sub-fresh')
       RETURNING id, password_hash, google_sub`,
    );
    assert.equal(oauthUser.rows[0].password_hash, null);
    assert.equal(oauthUser.rows[0].google_sub, 'google-sub-fresh');
    await assert.rejects(
      () => freshPool.query(
        `INSERT INTO users (email, password_hash, name)
         VALUES ('no-auth@fresh.test', NULL, 'No Auth')`,
      ),
      (error) => error.code === '23514',
    );
    await assert.rejects(
      () => freshPool.query(
        `INSERT INTO users (email, password_hash, name, google_sub)
         VALUES ('duplicate-google@fresh.test', NULL, 'Duplicate', 'google-sub-fresh')`,
      ),
      (error) => error.code === '23505',
    );

    await freshPool.query(
      `INSERT INTO session (sid, sess, expire)
       VALUES ('fresh-session', '{"user":{"id":1}}', NOW() + INTERVAL '1 hour')`,
    );
    await db.initializeDatabase(freshPool);

    const sessions = await freshPool.query('SELECT sid, sess FROM session WHERE sid = $1', ['fresh-session']);
    assert.equal(sessions.rowCount, 1);
    assert.deepEqual(sessions.rows[0].sess, { user: { id: 1 } });
  });

  await withTestSchema('studysync_ex3_upgrade_test', async (upgradePool) => {
    await upgradePool.query(schemaSql);
    await upgradePool.query(`
      CREATE TABLE schema_migrations (
        name VARCHAR(255) PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    for (const name of appliedMigrationNames.slice(0, 2)) {
      await upgradePool.query(migrationSql(name));
      await upgradePool.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    }

    const course = await upgradePool.query(
      "INSERT INTO courses (code, title) VALUES ('MIGRATION', 'Migration Course') RETURNING id",
    );
    const user = await upgradePool.query(
      `INSERT INTO users (email, password_hash, name)
       VALUES ('existing@upgrade.test', 'existing-hash-for-migration-test', 'Existing User')
       RETURNING id`,
    );
    const group = await upgradePool.query(
      `INSERT INTO study_groups (course_id, owner_id, name, description)
       VALUES ($1, $2, 'Existing Group', 'Existing description')
       RETURNING id`,
      [course.rows[0].id, user.rows[0].id],
    );
    await upgradePool.query(
      `INSERT INTO group_memberships (user_id, group_id, role)
       VALUES ($1, $2, 'owner')`,
      [user.rows[0].id, group.rows[0].id],
    );
    const startsAt = new Date(Date.now() + 86400000).toISOString();
    const endsAt = new Date(Date.parse(startsAt) + 3600000).toISOString();
    const studySession = await upgradePool.query(
      `INSERT INTO study_sessions (group_id, created_by, title, starts_at, ends_at)
       VALUES ($1, $2, 'Existing scheduled session', $3, $4)
       RETURNING id`,
      [group.rows[0].id, user.rows[0].id, startsAt, endsAt],
    );

    await db.initializeDatabase(upgradePool);
    await upgradePool.query(
      `UPDATE users SET google_sub = 'existing-google-sub' WHERE id = $1`,
      [user.rows[0].id],
    );
    await upgradePool.query(
      `INSERT INTO session (sid, sess, expire)
       VALUES ('existing-app-session', '{"user":{"id":1}}', NOW() + INTERVAL '1 hour')`,
    );
    await db.initializeDatabase(upgradePool);

    const migrations = await upgradePool.query('SELECT name FROM schema_migrations ORDER BY name');
    assert.deepEqual(migrations.rows.map((row) => row.name), appliedMigrationNames);

    const preserved = await upgradePool.query(
      `SELECT u.name, u.password_hash, u.google_sub, g.name AS group_name,
              g.description, gm.role, ss.title AS session_title, s.sid
       FROM users u
       JOIN study_groups g ON g.owner_id = u.id
       JOIN group_memberships gm ON gm.user_id = u.id AND gm.group_id = g.id
       JOIN study_sessions ss ON ss.group_id = g.id AND ss.created_by = u.id
       JOIN session s ON s.sid = 'existing-app-session'
       WHERE u.id = $1 AND g.id = $2 AND ss.id = $3`,
      [user.rows[0].id, group.rows[0].id, studySession.rows[0].id],
    );
    assert.equal(preserved.rowCount, 1);
    assert.equal(preserved.rows[0].name, 'Existing User');
    assert.equal(preserved.rows[0].password_hash, 'existing-hash-for-migration-test');
    assert.equal(preserved.rows[0].google_sub, 'existing-google-sub');
    assert.equal(preserved.rows[0].group_name, 'Existing Group');
    assert.equal(preserved.rows[0].description, 'Existing description');
    assert.equal(preserved.rows[0].role, 'owner');
    assert.equal(preserved.rows[0].session_title, 'Existing scheduled session');
    assert.equal(preserved.rows[0].sid, 'existing-app-session');
  });
});
