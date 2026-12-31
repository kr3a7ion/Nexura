-- Groups with the rooms held for them, their bill, and guests waiting for a room.

INSERT INTO counters (name, last) VALUES ('group', 0), ('waitlist', 0);

CREATE TABLE groups (
  id            TEXT    PRIMARY KEY,
  number        TEXT    NOT NULL UNIQUE,
  name          TEXT    NOT NULL,
  kind          TEXT    NOT NULL,
  organizer     TEXT    NOT NULL,
  phone         TEXT    NOT NULL,
  email         TEXT    NOT NULL,
  -- How far the agreement is. That a group is in the hotel, or has left, follows from its days.
  stage         TEXT    NOT NULL CHECK (stage IN ('tentative', 'contracted', 'confirmed')),
  contract      TEXT    NOT NULL CHECK (contract IN ('none', 'sent', 'signed')),
  -- Who pays for the rooms of the group's guests. Part 7 puts the nights on that bill.
  rooms_paid_by TEXT    NOT NULL CHECK (rooms_paid_by IN ('group', 'guests')),
  deposit_pct   INTEGER NOT NULL CHECK (deposit_pct BETWEEN 0 AND 100),
  notes         TEXT    NOT NULL,
  arrival       TEXT    NOT NULL,
  departure     TEXT    NOT NULL,
  rate_plan_id  TEXT    NOT NULL REFERENCES rate_plans (id),
  -- The last day the rooms are held. The next working day, those that nobody has taken go on sale.
  cutoff        TEXT    NOT NULL,
  cancelled_at  INTEGER,
  cancel_reason TEXT    NOT NULL DEFAULT '',
  version       INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  created_by    TEXT    NOT NULL REFERENCES staff (id),
  updated_at    INTEGER NOT NULL,
  CHECK (departure > arrival),
  CHECK (cutoff <= arrival)
);
CREATE INDEX groups_arrival ON groups (arrival, id);

CREATE TABLE group_rooms (
  group_id     TEXT    NOT NULL REFERENCES groups (id),
  night        TEXT    NOT NULL,
  room_type_id TEXT    NOT NULL REFERENCES room_types (id),
  -- How many were promised, with the ones the group's guests have taken. A release does not change it.
  held         INTEGER NOT NULL CHECK (held > 0),
  -- Agreed with the group, before tax.
  rate_kobo    INTEGER NOT NULL CHECK (rate_kobo >= 0),
  released_at  INTEGER,
  PRIMARY KEY (group_id, night, room_type_id)
) WITHOUT ROWID;
CREATE INDEX group_rooms_held ON group_rooms (night) WHERE released_at IS NULL;

ALTER TABLE bookings ADD COLUMN group_id TEXT REFERENCES groups (id);
CREATE INDEX bookings_group ON bookings (group_id) WHERE group_id IS NOT NULL;

-- Made again, because a bill now belongs to a booking or to a group.
CREATE TABLE folios_new (
  id         TEXT    PRIMARY KEY,
  number     TEXT    NOT NULL UNIQUE,
  booking_id TEXT    REFERENCES bookings (id),
  group_id   TEXT    REFERENCES groups (id),
  created_at INTEGER NOT NULL,
  CHECK ((booking_id IS NULL) <> (group_id IS NULL))
);
INSERT INTO folios_new (id, number, booking_id, created_at) SELECT id, number, booking_id, created_at FROM folios;
DROP TABLE folios;
ALTER TABLE folios_new RENAME TO folios;
CREATE INDEX folios_booking ON folios (booking_id);
CREATE INDEX folios_group ON folios (group_id);

-- Guests who want a type that is full on their nights. A row goes when they book, give up, or a week after their nights.
CREATE TABLE waitlist (
  id           TEXT    PRIMARY KEY,
  number       TEXT    NOT NULL UNIQUE,
  name         TEXT    NOT NULL,
  phone        TEXT    NOT NULL,
  email        TEXT    NOT NULL,
  is_vip       INTEGER NOT NULL CHECK (is_vip IN (0, 1)),
  room_type_id TEXT    NOT NULL REFERENCES room_types (id),
  arrival      TEXT    NOT NULL,
  departure    TEXT    NOT NULL,
  source       TEXT    NOT NULL,
  notes        TEXT    NOT NULL,
  -- Rooms are offered in this order.
  position     INTEGER NOT NULL,
  called_at    INTEGER,
  version      INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL,
  created_by   TEXT    NOT NULL REFERENCES staff (id),
  updated_at   INTEGER NOT NULL,
  CHECK (departure > arrival)
);

CREATE TABLE waitlist_offers (
  id        TEXT    PRIMARY KEY,
  entry_id  TEXT    NOT NULL REFERENCES waitlist (id) ON DELETE CASCADE,
  room_id   TEXT    NOT NULL REFERENCES rooms (id),
  arrival   TEXT    NOT NULL,
  departure TEXT    NOT NULL,
  made_at   INTEGER NOT NULL,
  -- Empty until the guest has been told. The time to answer starts then.
  answer_by INTEGER,
  ended_at  INTEGER,
  ended     TEXT    CHECK (ended IN ('declined', 'no answer', 'ran out', 'withdrawn')),
  CHECK ((ended_at IS NULL) = (ended IS NULL))
);
CREATE INDEX waitlist_offers_entry ON waitlist_offers (entry_id);
CREATE UNIQUE INDEX waitlist_offers_open ON waitlist_offers (entry_id) WHERE ended_at IS NULL;

-- The nights of open offers. The key is why two waiting guests are never offered the same room, whatever the code above does.
CREATE TABLE offered_nights (
  night    TEXT NOT NULL,
  room_id  TEXT NOT NULL REFERENCES rooms (id),
  offer_id TEXT NOT NULL REFERENCES waitlist_offers (id) ON DELETE CASCADE,
  PRIMARY KEY (night, room_id)
) WITHOUT ROWID;
CREATE INDEX offered_nights_offer ON offered_nights (offer_id);
