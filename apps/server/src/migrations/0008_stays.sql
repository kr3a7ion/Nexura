-- Guests in the house: who is in which room, their ID and door keys, and how clean each room is.

-- Which key file the encrypted values below were made with: a code made from the key, not the key. Empty until the
-- first start.
ALTER TABLE hotel ADD COLUMN key_id TEXT;

-- The room the guest is in, or was last in. room_nights says which room each night is for, which may be another one
-- until the guest moves.
ALTER TABLE bookings ADD COLUMN room_id TEXT REFERENCES rooms (id);
ALTER TABLE bookings ADD COLUMN checked_in_at INTEGER;
ALTER TABLE bookings ADD COLUMN checked_out_at INTEGER;
-- The time on the day of departure, such as 14:00. Empty: the hotel's own check-out time.
ALTER TABLE bookings ADD COLUMN leaves_by TEXT;
-- Why a guest who left later than booked did not pay for the nights since then.
ALTER TABLE bookings ADD COLUMN overdue_reason TEXT;
-- Nobody gets a room that someone is still in, whatever the code does.
CREATE UNIQUE INDEX bookings_in_room ON bookings (room_id) WHERE status = 'in house';
CREATE INDEX bookings_left ON bookings (checked_out_at) WHERE checked_out_at IS NOT NULL;

CREATE TABLE booking_notes (
  id         TEXT    PRIMARY KEY,
  booking_id TEXT    NOT NULL REFERENCES bookings (id),
  text       TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT    NOT NULL REFERENCES staff (id)
);
CREATE INDEX booking_notes_booking ON booking_notes (booking_id);

-- The ID that the desk saw at each check-in.
CREATE TABLE guest_ids (
  booking_id    TEXT    PRIMARY KEY REFERENCES bookings (id),
  type          TEXT    NOT NULL,
  sealed_number BLOB    NOT NULL,
  -- To tell two IDs apart without opening the number. Empty for a short one.
  last_four     TEXT    NOT NULL,
  expires_on    TEXT,
  seen_at       INTEGER NOT NULL,
  seen_by       TEXT    NOT NULL REFERENCES staff (id)
) WITHOUT ROWID;

-- A room with no row has been inspected.
CREATE TABLE room_cleaning (
  room_id    TEXT    PRIMARY KEY REFERENCES rooms (id),
  state      TEXT    NOT NULL CHECK (state IN ('dirty', 'cleaning', 'clean', 'inspected')),
  version    INTEGER NOT NULL,
  changed_at INTEGER NOT NULL,
  changed_by TEXT    NOT NULL REFERENCES staff (id)
) WITHOUT ROWID;

-- Cards and door codes. A key works until valid_until, or until it is ended. lock_state says whether the lock knows
-- that already: a job goes on telling it until it answers.
CREATE TABLE door_keys (
  id          TEXT    PRIMARY KEY,
  booking_id  TEXT    NOT NULL REFERENCES bookings (id),
  room_id     TEXT    NOT NULL REFERENCES rooms (id),
  kind        TEXT    NOT NULL CHECK (kind IN ('card', 'code')),
  -- Deleted when the lock has confirmed the end of it.
  sealed_code BLOB,
  valid_until INTEGER NOT NULL,
  lock_state  TEXT    NOT NULL DEFAULT 'working' CHECK (lock_state IN ('working', 'offline', 'failed', 'done')),
  version     INTEGER NOT NULL DEFAULT 1,
  made_at     INTEGER NOT NULL,
  made_by     TEXT    NOT NULL REFERENCES staff (id),
  ended_at    INTEGER,
  ended_by    TEXT    REFERENCES staff (id),
  CHECK (kind = 'code' OR sealed_code IS NULL),
  CHECK (kind = 'card' OR sealed_code IS NOT NULL OR (ended_at IS NOT NULL AND lock_state = 'done')),
  CHECK ((ended_at IS NULL) = (ended_by IS NULL))
);
CREATE INDEX door_keys_booking ON door_keys (booking_id);
CREATE INDEX door_keys_room ON door_keys (room_id) WHERE ended_at IS NULL OR lock_state <> 'done';
CREATE TRIGGER door_keys_stay_ended BEFORE UPDATE ON door_keys WHEN OLD.ended_at IS NOT NULL AND NEW.ended_at IS NULL
BEGIN
  SELECT RAISE(ABORT, 'a key that was ended never works again');
END;
