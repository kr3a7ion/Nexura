-- People, how they sign in, and what they may open. Times are milliseconds since 1970.

-- The departments this hotel has. First-run setup switches off the ones it does not.
CREATE TABLE departments (
  id    TEXT    PRIMARY KEY,
  is_on INTEGER NOT NULL CHECK (is_on IN (0, 1))
);
INSERT INTO departments (id, is_on) VALUES
  ('front-office', 1), ('access-security', 1), ('housekeeping', 1), ('maintenance', 1), ('restaurant-pos', 1),
  ('finance', 1), ('inventory', 1), ('hr', 1), ('communications', 1), ('fleet', 1), ('reports', 1),
  ('it-system', 1), ('properties-settings', 1);

CREATE TABLE roles (
  id         TEXT    PRIMARY KEY,
  version    INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER
);
INSERT INTO roles (id) VALUES
  ('MGT'), ('FD'), ('RSV'), ('HK'), ('MX'), ('RT'), ('FIN'), ('STH'), ('SEC'), ('IT'), ('FLT'), ('DRV'), ('HR');

-- What a manager changed. The start is in packages/contract/people/departments.ts, so a new
-- screen gets its place without touching what the hotel chose.
CREATE TABLE role_departments (
  role       TEXT    NOT NULL REFERENCES roles (id),
  department TEXT    NOT NULL REFERENCES departments (id),
  is_open    INTEGER NOT NULL CHECK (is_open IN (0, 1)),
  PRIMARY KEY (role, department)
) WITHOUT ROWID;

CREATE TABLE role_closed_screens (
  role   TEXT NOT NULL REFERENCES roles (id),
  screen TEXT NOT NULL,
  PRIMARY KEY (role, screen)
) WITHOUT ROWID;

-- Everyone who works here. Not everyone has a sign-in.
CREATE TABLE staff (
  id          TEXT    PRIMARY KEY,
  name        TEXT    NOT NULL,
  job_title   TEXT    NOT NULL,
  department  TEXT    NOT NULL,
  level       TEXT    NOT NULL CHECK (level IN ('Staff', 'Supervisor', 'Manager')),
  -- Set when the person leaves. It closes their sign-in, also when the day is still to come.
  left_on     TEXT,
  left_reason TEXT,
  -- One version for the person, their sign-in and their blocks: screens show them as one.
  version     INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  created_by  TEXT,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE person_blocks (
  person_id TEXT NOT NULL REFERENCES staff (id) ON DELETE CASCADE,
  screen    TEXT NOT NULL,
  -- 1 when HR or a hotel manager closed it. The department's own manager cannot open it again.
  by_hotel  INTEGER NOT NULL CHECK (by_hotel IN (0, 1)),
  PRIMARY KEY (person_id, screen)
) WITHOUT ROWID;

-- The sign-in of a person on the staff list.
CREATE TABLE users (
  person_id          TEXT    PRIMARY KEY REFERENCES staff (id) ON DELETE CASCADE,
  username           TEXT    NOT NULL UNIQUE,
  password_hash      TEXT    NOT NULL,
  -- 1 while the password is a temporary one.
  must_change        INTEGER NOT NULL CHECK (must_change IN (0, 1)),
  role               TEXT    NOT NULL REFERENCES roles (id),
  first_signed_in_at INTEGER
);

-- The owner of the hotel is whoever has a row here.
CREATE TABLE owner_reset_codes (
  person_id TEXT    PRIMARY KEY REFERENCES users (person_id),
  code_hash TEXT    NOT NULL,
  made_at   INTEGER NOT NULL
);

-- Browsers that IT registered. The browser holds the token, and here is only its hash.
CREATE TABLE devices (
  id         TEXT    PRIMARY KEY,
  name       TEXT    NOT NULL,
  token_hash TEXT    NOT NULL UNIQUE,
  version    INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  created_by TEXT    NOT NULL,
  removed_at INTEGER
);

-- Ending a session deletes its row.
CREATE TABLE sessions (
  id         TEXT    PRIMARY KEY,
  token_hash TEXT    NOT NULL UNIQUE,
  person_id  TEXT    NOT NULL REFERENCES users (person_id) ON DELETE CASCADE,
  device_id  TEXT    REFERENCES devices (id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_person ON sessions (person_id);

CREATE TABLE sign_in_failures (
  -- A person's id. For a username nobody has, a code made from it: people type passwords there by mistake.
  subject      TEXT    NOT NULL,
  -- Empty for all browsers that are not registered: together they have one count.
  device_id    TEXT    NOT NULL,
  fails        INTEGER NOT NULL,
  locked_until INTEGER,
  last_at      INTEGER NOT NULL,
  PRIMARY KEY (subject, device_id)
) WITHOUT ROWID;

-- Empty until first-run setup is finished.
ALTER TABLE hotel ADD COLUMN set_up_at INTEGER;
