ALTER TABLE study_groups
  ADD COLUMN IF NOT EXISTS max_members INTEGER NOT NULL DEFAULT 20;

ALTER TABLE study_groups
  DROP CONSTRAINT IF EXISTS study_groups_max_members_positive;

ALTER TABLE study_groups
  ADD CONSTRAINT study_groups_max_members_positive CHECK (max_members >= 1);

CREATE TABLE IF NOT EXISTS study_sessions (
  id SERIAL PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES study_groups(id) ON DELETE CASCADE,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(160) NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  location VARCHAR(255) NOT NULL DEFAULT '',
  cancelled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT study_sessions_valid_interval CHECK (ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_study_sessions_group_upcoming
  ON study_sessions(group_id, starts_at)
  WHERE cancelled_at IS NULL;

CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE study_sessions
  DROP CONSTRAINT IF EXISTS study_sessions_no_overlap;

ALTER TABLE study_sessions
  ADD CONSTRAINT study_sessions_no_overlap
  EXCLUDE USING gist (
    group_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  )
  WHERE (cancelled_at IS NULL);
