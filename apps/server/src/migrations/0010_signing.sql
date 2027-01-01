-- Signing the registration card. It holds the guest's details, so cards are encrypted (section 9.3).

-- How guests sign at a registered computer, and the code to pair a tablet with it.
CREATE TABLE sign_desks (
  desk_id    TEXT    PRIMARY KEY REFERENCES devices (id),
  signs_on   TEXT    NOT NULL DEFAULT 'screen' CHECK (signs_on IN ('tablet', 'pad', 'screen')),
  -- Counts up with each change, so a screen knows which news is newer.
  version    INTEGER NOT NULL DEFAULT 1,
  code_hash  TEXT    UNIQUE,
  code_until INTEGER,
  code_by    TEXT    REFERENCES staff (id),
  CHECK ((code_hash IS NULL) = (code_until IS NULL) AND (code_hash IS NULL) = (code_by IS NULL))
);

-- Wrong codes of the last minute.
CREATE TABLE sign_code_tries (
  at INTEGER NOT NULL
);

CREATE TABLE sign_tablets (
  id         TEXT    PRIMARY KEY,
  desk_id    TEXT    NOT NULL REFERENCES devices (id),
  -- "Reception 1 tablet 2". A tablet that was lost or replaced keeps its name.
  name       TEXT    NOT NULL,
  token_hash TEXT    NOT NULL UNIQUE,
  paired_at  INTEGER NOT NULL,
  paired_by  TEXT    NOT NULL REFERENCES staff (id),
  ended_at   INTEGER,
  seen_at    INTEGER NOT NULL,
  battery    INTEGER
);
CREATE UNIQUE INDEX sign_tablets_desk ON sign_tablets (desk_id) WHERE ended_at IS NULL;

-- A card that is out for signing. It is removed after a day.
CREATE TABLE sign_requests (
  id          TEXT    PRIMARY KEY,
  -- Empty on a computer that is not registered.
  desk_id     TEXT    REFERENCES devices (id),
  tablet_id   TEXT    REFERENCES sign_tablets (id),
  device      TEXT    NOT NULL CHECK (device IN ('tablet', 'pad', 'screen')),
  state       TEXT    NOT NULL CHECK (state IN ('sent', 'reading', 'signed', 'cancelled', 'ended')),
  -- Gone as soon as the request is over.
  sealed_card BLOB,
  card_hash   TEXT    NOT NULL,
  asked_at    INTEGER NOT NULL,
  asked_by    TEXT    NOT NULL REFERENCES staff (id),
  until       INTEGER NOT NULL,
  shown_at    INTEGER,
  CHECK ((device = 'tablet') = (tablet_id IS NOT NULL)),
  CHECK ((state IN ('sent', 'reading')) = (sealed_card IS NOT NULL))
);
CREATE UNIQUE INDEX sign_requests_open ON sign_requests (desk_id) WHERE state IN ('sent', 'reading');

-- The card exactly as the guest read it, and their mark. One that no check-in used is removed after a day.
CREATE TABLE signatures (
  id             TEXT    PRIMARY KEY,
  -- Makes a second copy of the same signature harmless. Empty for paper.
  request_id     TEXT    UNIQUE,
  booking_id     TEXT    UNIQUE REFERENCES bookings (id),
  method         TEXT    NOT NULL CHECK (method IN ('tablet', 'pad', 'screen', 'paper')),
  sealed_card    BLOB    NOT NULL,
  -- SHA-256 of the card's text. The screen said that it showed this one.
  card_hash      TEXT    NOT NULL,
  drawing        TEXT,
  asked_at       INTEGER NOT NULL,
  -- Empty when the device did not say.
  shown_at       INTEGER,
  signed_at      INTEGER NOT NULL,
  -- Who was at the desk.
  taken_by       TEXT    NOT NULL REFERENCES staff (id),
  desk_id        TEXT    REFERENCES devices (id),
  tablet_id      TEXT    REFERENCES sign_tablets (id),
  CHECK ((method = 'paper') = (drawing IS NULL)),
  CHECK ((method = 'paper') = (request_id IS NULL))
);

CREATE TRIGGER signatures_only_used_once BEFORE UPDATE ON signatures
WHEN OLD.booking_id IS NOT NULL OR NEW.booking_id IS NULL
  OR NEW.id IS NOT OLD.id OR NEW.request_id IS NOT OLD.request_id OR NEW.method IS NOT OLD.method
  OR NEW.sealed_card IS NOT OLD.sealed_card OR NEW.card_hash IS NOT OLD.card_hash OR NEW.drawing IS NOT OLD.drawing
  OR NEW.asked_at IS NOT OLD.asked_at OR NEW.shown_at IS NOT OLD.shown_at
  OR NEW.signed_at IS NOT OLD.signed_at OR NEW.taken_by IS NOT OLD.taken_by OR NEW.desk_id IS NOT OLD.desk_id OR NEW.tablet_id IS NOT OLD.tablet_id
BEGIN
  SELECT RAISE(ABORT, 'a signature never changes');
END;
CREATE TRIGGER signatures_no_delete BEFORE DELETE ON signatures WHEN OLD.booking_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'a signature is never removed');
END;
