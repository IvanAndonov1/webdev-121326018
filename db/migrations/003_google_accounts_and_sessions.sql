ALTER TABLE users
  ALTER COLUMN password_hash DROP NOT NULL;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS google_sub VARCHAR(255);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub_unique
  ON users(google_sub)
  WHERE google_sub IS NOT NULL;

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_auth_method_present;

ALTER TABLE users
  ADD CONSTRAINT users_auth_method_present
  CHECK (password_hash IS NOT NULL OR google_sub IS NOT NULL);

CREATE TABLE IF NOT EXISTS session (
  sid VARCHAR NOT NULL PRIMARY KEY,
  sess JSON NOT NULL,
  expire TIMESTAMP(6) NOT NULL
);

CREATE INDEX IF NOT EXISTS "IDX_session_expire"
  ON session(expire);
