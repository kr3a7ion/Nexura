-- Who cleans and inspects each room, guests who are not to be disturbed, and going into their rooms.

ALTER TABLE room_cleaning ADD COLUMN cleaner_id TEXT REFERENCES staff (id);
-- Everyone who was given it or worked on it since it was dirty, as a list of their ids. None of them inspects it.
ALTER TABLE room_cleaning ADD COLUMN workers TEXT NOT NULL DEFAULT '[]';
ALTER TABLE room_cleaning ADD COLUMN cleaned_by TEXT REFERENCES staff (id);
UPDATE room_cleaning SET cleaned_by = changed_by WHERE state = 'clean';
UPDATE room_cleaning SET workers = json_array(changed_by) WHERE state IN ('cleaning', 'clean');
-- Why it has to be cleaned, when that is not plain.
ALTER TABLE room_cleaning ADD COLUMN note TEXT NOT NULL DEFAULT '';

-- It counts as long as this guest is still to come into this room, and the room has not passed.
CREATE TABLE rushes (
  room_id    TEXT    PRIMARY KEY REFERENCES rooms (id),
  booking_id TEXT    NOT NULL REFERENCES bookings (id),
  asked_at   INTEGER NOT NULL,
  asked_by   TEXT    NOT NULL REFERENCES staff (id)
) WITHOUT ROWID;

CREATE TABLE inspections (
  id           TEXT    PRIMARY KEY,
  room_id      TEXT    NOT NULL REFERENCES rooms (id),
  cleaned_by   TEXT    NOT NULL REFERENCES staff (id),
  inspected_by TEXT    NOT NULL REFERENCES staff (id),
  inspected_at INTEGER NOT NULL,
  is_passed    INTEGER NOT NULL CHECK (is_passed IN (0, 1)),
  -- The words of the list, so it still says the same when the list has changed.
  failed       TEXT    NOT NULL,
  notes        TEXT    NOT NULL,
  CHECK (inspected_by <> cleaned_by)
);
CREATE TRIGGER inspections_no_update BEFORE UPDATE ON inspections
BEGIN
  SELECT RAISE(ABORT, 'inspections is only added to');
END;
CREATE TRIGGER inspections_no_delete BEFORE DELETE ON inspections
BEGIN
  SELECT RAISE(ABORT, 'inspections is only added to');
END;

-- Each time it was turned on. It goes with the guest to another room.
CREATE TABLE do_not_disturb (
  id         TEXT    PRIMARY KEY,
  booking_id TEXT    NOT NULL REFERENCES bookings (id),
  -- Turned off and on again without anyone seeing the guest, it goes on from the first time.
  since      INTEGER NOT NULL,
  until      INTEGER,
  set_by     TEXT    NOT NULL REFERENCES staff (id),
  -- When everyone was told that a check is due.
  told_at    INTEGER,
  ended_at   INTEGER,
  -- Where the guest was then.
  room_id    TEXT    REFERENCES rooms (id),
  -- Both are empty when its time was up or the guest left.
  ended_by   TEXT    REFERENCES staff (id),
  end_reason TEXT,
  CHECK ((ended_at IS NULL) = (room_id IS NULL)),
  CHECK ((ended_by IS NULL) = (end_reason IS NULL))
);
CREATE UNIQUE INDEX do_not_disturb_on ON do_not_disturb (booking_id) WHERE ended_at IS NULL;
CREATE INDEX do_not_disturb_booking ON do_not_disturb (booking_id);

CREATE TABLE welfare_checks (
  id         TEXT    PRIMARY KEY,
  booking_id TEXT    NOT NULL REFERENCES bookings (id),
  room_id    TEXT    NOT NULL REFERENCES rooms (id),
  outcome    TEXT    NOT NULL CHECK (outcome IN ('well', 'left alone', 'no answer')),
  note       TEXT    NOT NULL,
  checked_at INTEGER NOT NULL,
  checked_by TEXT    NOT NULL REFERENCES staff (id)
);
CREATE INDEX welfare_checks_booking ON welfare_checks (booking_id);
CREATE TRIGGER welfare_checks_no_update BEFORE UPDATE ON welfare_checks
BEGIN
  SELECT RAISE(ABORT, 'welfare_checks is only added to');
END;
CREATE TRIGGER welfare_checks_no_delete BEFORE DELETE ON welfare_checks
BEGIN
  SELECT RAISE(ABORT, 'welfare_checks is only added to');
END;

-- The table again: a request to go into a room has no bill and no money, only managers decide on it, and it can end
-- without an answer.
CREATE TABLE approvals_new (
  id          TEXT    PRIMARY KEY,
  number      TEXT    NOT NULL UNIQUE,
  kind        TEXT    NOT NULL,
  -- What runs when someone says yes: a command by its name, with the input that was asked for.
  command     TEXT    NOT NULL,
  input       TEXT    NOT NULL,
  -- What it is about. Asking for the same again takes the place of the request that still waits.
  subject     TEXT    NOT NULL,
  -- Empty: only hotel managers decide.
  department  TEXT,
  folio_id    TEXT    REFERENCES folios (id),
  amount_kobo INTEGER,
  detail      TEXT    NOT NULL,
  reason      TEXT    NOT NULL,
  asked_at    INTEGER NOT NULL,
  asked_by    TEXT    NOT NULL REFERENCES staff (id),
  status      TEXT    NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'declined', 'too late', 'replaced', 'withdrawn')),
  decided_at  INTEGER,
  decided_by  TEXT    REFERENCES staff (id),
  note        TEXT    NOT NULL DEFAULT '',
  CHECK ((status IN ('waiting', 'replaced', 'withdrawn')) = (decided_by IS NULL)),
  CHECK (decided_by <> asked_by),
  CHECK ((folio_id IS NULL) = (kind = 'room entry') AND (amount_kobo IS NULL) = (kind = 'room entry') AND (department IS NULL) = (kind = 'room entry'))
);
INSERT INTO approvals_new SELECT * FROM approvals ORDER BY rowid;
DROP TABLE approvals;
ALTER TABLE approvals_new RENAME TO approvals;
CREATE UNIQUE INDEX approvals_waiting ON approvals (command, subject) WHERE status = 'waiting';
CREATE INDEX approvals_folio ON approvals (folio_id);
CREATE TRIGGER approvals_decided_once BEFORE UPDATE ON approvals WHEN OLD.status <> 'waiting'
BEGIN
  SELECT RAISE(ABORT, 'a request is decided once');
END;
CREATE TRIGGER approvals_same_request BEFORE UPDATE OF id, number, kind, command, input, subject, department, folio_id, amount_kobo, detail, reason, asked_at, asked_by ON approvals
BEGIN
  SELECT RAISE(ABORT, 'what was asked never changes');
END;
CREATE TRIGGER approvals_no_delete BEFORE DELETE ON approvals
BEGIN
  SELECT RAISE(ABORT, 'approvals is only added to');
END;

-- Each time someone asked to go into a room that is not to be disturbed, or went in. Whether it waits, was approved or
-- has run out is worked out from the approval and the time.
CREATE TABLE room_entries (
  id            TEXT    PRIMARY KEY,
  booking_id    TEXT    NOT NULL REFERENCES bookings (id),
  room_id       TEXT    NOT NULL REFERENCES rooms (id),
  why           TEXT    CHECK (why IN ('no answer', 'repair', 'other')),
  saw           TEXT,
  asked_at      INTEGER NOT NULL,
  asked_by      TEXT    NOT NULL REFERENCES staff (id),
  approval_id   TEXT    UNIQUE REFERENCES approvals (id),
  told_again_at INTEGER,
  ended_because TEXT    CHECK (ended_because IN ('off', 'moved', 'left', 'unused', 'cancelled')),
  in_danger     INTEGER NOT NULL DEFAULT 0 CHECK (in_danger IN (0, 1)),
  entered_at    INTEGER,
  entered_by    TEXT    REFERENCES staff (id),
  first_person  TEXT    REFERENCES staff (id),
  second_person TEXT    REFERENCES staff (id),
  found         TEXT    CHECK (found IN ('well', 'needs help', 'nobody')),
  note          TEXT    NOT NULL DEFAULT '',
  recorded_at   INTEGER,
  recorded_by   TEXT    REFERENCES staff (id),
  reviewed_at   INTEGER,
  reviewed_by   TEXT    REFERENCES staff (id),
  review_note   TEXT    NOT NULL DEFAULT '',
  version       INTEGER NOT NULL DEFAULT 1,
  CHECK (in_danger = 1 OR approval_id IS NOT NULL),
  CHECK (ended_because IS NULL OR entered_at IS NULL),
  CHECK (first_person <> second_person),
  CHECK (found IS NULL OR (entered_at IS NOT NULL AND first_person IS NOT NULL AND second_person IS NOT NULL AND recorded_at IS NOT NULL AND recorded_by IS NOT NULL)),
  CHECK (reviewed_by IS NULL OR (entered_at IS NOT NULL AND (found IS NOT NULL OR review_note <> ''))),
  CHECK (reviewed_by NOT IN (asked_by, entered_by, first_person, second_person, recorded_by))
);
CREATE INDEX room_entries_booking ON room_entries (booking_id);
CREATE TRIGGER room_entries_recorded BEFORE UPDATE ON room_entries
WHEN OLD.reviewed_by IS NOT NULL OR (OLD.found IS NOT NULL AND (NEW.reviewed_by IS NULL
  OR json_array(OLD.id, OLD.booking_id, OLD.room_id, OLD.why, OLD.saw, OLD.asked_at, OLD.asked_by, OLD.approval_id, OLD.in_danger, OLD.entered_at, OLD.entered_by, OLD.first_person, OLD.second_person, OLD.found, OLD.note, OLD.recorded_at, OLD.recorded_by)
  <> json_array(NEW.id, NEW.booking_id, NEW.room_id, NEW.why, NEW.saw, NEW.asked_at, NEW.asked_by, NEW.approval_id, NEW.in_danger, NEW.entered_at, NEW.entered_by, NEW.first_person, NEW.second_person, NEW.found, NEW.note, NEW.recorded_at, NEW.recorded_by)))
BEGIN
  SELECT RAISE(ABORT, 'what was found never changes, and is reviewed once');
END;
CREATE TRIGGER room_entries_no_delete BEFORE DELETE ON room_entries
BEGIN
  SELECT RAISE(ABORT, 'room_entries is only added to');
END;
