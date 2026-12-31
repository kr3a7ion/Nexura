-- Room types, rooms, prices, tax, closures, and who holds which room on which night.
-- Money is in whole kobo. A night is text such as 2026-06-24, and ends on the next morning.

-- The day the books are on. Setup gives the first one.
ALTER TABLE hotel ADD COLUMN business_date TEXT;

-- Named groups of values, checked by the shapes in packages/contract/settings. A missing one has its
-- starting values. The audit log keeps every earlier value.
CREATE TABLE settings (
  name  TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE extras (
  position   INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL,
  price_kobo INTEGER NOT NULL CHECK (price_kobo >= 0),
  per        TEXT    NOT NULL CHECK (per IN ('stay', 'night', 'trip'))
);

CREATE TABLE room_types (
  id          TEXT    PRIMARY KEY,
  -- A short label such as DLX. The id is what everything else points to.
  code        TEXT    NOT NULL,
  name        TEXT    NOT NULL,
  position    INTEGER NOT NULL,
  max_guests  INTEGER NOT NULL CHECK (max_guests >= 1),
  beds        TEXT    NOT NULL,
  size        TEXT    NOT NULL,
  amenities   TEXT    NOT NULL,
  description TEXT    NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  created_by  TEXT    NOT NULL,
  updated_at  INTEGER NOT NULL,
  -- Old bookings still point to it.
  removed_at  INTEGER
);
CREATE UNIQUE INDEX room_types_code ON room_types (code) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX room_types_name ON room_types (lower(name)) WHERE removed_at IS NULL;

-- Each price holds from its night until the next row.
CREATE TABLE room_type_prices (
  room_type_id TEXT    NOT NULL REFERENCES room_types (id),
  from_night   TEXT    NOT NULL,
  price_kobo   INTEGER NOT NULL CHECK (price_kobo > 0),
  PRIMARY KEY (room_type_id, from_night)
) WITHOUT ROWID;

CREATE TABLE rooms (
  id           TEXT    PRIMARY KEY,
  -- What the door says.
  number       TEXT    NOT NULL,
  floor        INTEGER NOT NULL,
  room_type_id TEXT    NOT NULL REFERENCES room_types (id),
  version      INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL,
  created_by   TEXT    NOT NULL,
  removed_at   INTEGER
);
CREATE UNIQUE INDEX rooms_number ON rooms (number) WHERE removed_at IS NULL;

CREATE TABLE rate_plans (
  id         TEXT    PRIMARY KEY,
  name       TEXT    NOT NULL,
  dates      TEXT    NOT NULL,
  is_on      INTEGER NOT NULL CHECK (is_on IN (0, 1)),
  version    INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  created_by TEXT    NOT NULL,
  updated_at INTEGER NOT NULL,
  removed_at INTEGER
);
CREATE UNIQUE INDEX rate_plans_name ON rate_plans (lower(name)) WHERE removed_at IS NULL;

CREATE TABLE rate_plan_types (
  rate_plan_id TEXT NOT NULL REFERENCES rate_plans (id),
  room_type_id TEXT NOT NULL REFERENCES room_types (id),
  PRIMARY KEY (rate_plan_id, room_type_id)
) WITHOUT ROWID;

-- The price of one room type; the others keep their ratio to it. Both empty: every type at its own price.
CREATE TABLE rate_plan_prices (
  rate_plan_id TEXT    NOT NULL REFERENCES rate_plans (id),
  from_night   TEXT    NOT NULL,
  room_type_id TEXT    REFERENCES room_types (id),
  price_kobo   INTEGER CHECK (price_kobo > 0),
  PRIMARY KEY (rate_plan_id, from_night),
  CHECK ((room_type_id IS NULL) = (price_kobo IS NULL))
) WITHOUT ROWID;

-- A price for one night, in place of the plan's.
CREATE TABLE rate_days (
  rate_plan_id TEXT    NOT NULL REFERENCES rate_plans (id),
  room_type_id TEXT    NOT NULL REFERENCES room_types (id),
  night        TEXT    NOT NULL,
  price_kobo   INTEGER NOT NULL CHECK (price_kobo > 0),
  PRIMARY KEY (rate_plan_id, room_type_id, night)
) WITHOUT ROWID;

-- What new bookings must keep to, in every plan.
CREATE TABLE night_rules (
  room_type_id TEXT    NOT NULL REFERENCES room_types (id),
  night        TEXT    NOT NULL,
  is_closed    INTEGER NOT NULL CHECK (is_closed IN (0, 1)),
  min_nights   INTEGER NOT NULL CHECK (min_nights >= 1),
  PRIMARY KEY (room_type_id, night)
) WITHOUT ROWID;

-- Each rate holds from its day until the next row of its kind. No row: the tax is off.
CREATE TABLE tax_codes (
  id         TEXT    PRIMARY KEY,
  kind       TEXT    NOT NULL CHECK (kind IN ('vat', 'withholding', 'consumption', 'tourismLevy')),
  from_day   TEXT    NOT NULL,
  -- In hundredths of a percent.
  rate_bp    INTEGER NOT NULL CHECK (rate_bp >= 0),
  version    INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  created_by TEXT,
  UNIQUE (kind, from_day)
);
INSERT INTO tax_codes (id, kind, from_day, rate_bp, created_at) VALUES
  ('vat-2020', 'vat', '2020-02-01', 750, 0),
  ('withholding-start', 'withholding', '2020-02-01', 500, 0);

CREATE TABLE room_closures (
  id          TEXT    PRIMARY KEY,
  room_id     TEXT    NOT NULL REFERENCES rooms (id),
  from_night  TEXT    NOT NULL,
  -- The last night. Empty: until it is fixed.
  until_night TEXT,
  reason      TEXT    NOT NULL,
  created_at  INTEGER NOT NULL,
  created_by  TEXT    NOT NULL,
  reopened_at INTEGER,
  reopened_by TEXT,
  CHECK (until_night >= from_night)
);

CREATE TABLE closed_nights (
  closure_id TEXT NOT NULL REFERENCES room_closures (id),
  night      TEXT NOT NULL,
  room_id    TEXT NOT NULL REFERENCES rooms (id),
  PRIMARY KEY (closure_id, night)
) WITHOUT ROWID;
CREATE INDEX closed_nights_night ON closed_nights (night, room_id);

-- The one truth about who holds what: one row for each booking and night (section 4.6).
-- Part 6 brings the bookings, and makes this table again with a reference to them.
CREATE TABLE room_nights (
  booking_id   TEXT    NOT NULL,
  night        TEXT    NOT NULL,
  -- The room's own type once there is a room. Before that, the type booked.
  room_type_id TEXT    NOT NULL REFERENCES room_types (id),
  room_id      TEXT    REFERENCES rooms (id),
  rate_kobo    INTEGER NOT NULL CHECK (rate_kobo >= 0),
  -- 1 while the row holds a room. A guest may owe a night whose room is free again.
  occupies     INTEGER NOT NULL CHECK (occupies IN (0, 1)),
  charge       TEXT    NOT NULL CHECK (charge IN ('planned', 'posted', 'dropped')),
  PRIMARY KEY (booking_id, night)
) WITHOUT ROWID;
-- Nobody shares a room by mistake, whatever the code above does.
CREATE UNIQUE INDEX room_nights_room ON room_nights (room_id, night) WHERE occupies = 1 AND room_id IS NOT NULL;
CREATE INDEX room_nights_count ON room_nights (night, room_type_id) WHERE occupies = 1;
