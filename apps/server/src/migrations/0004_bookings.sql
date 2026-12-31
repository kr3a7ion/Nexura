-- Guests, bookings, and the money a booking brings before the guest arrives.

-- The last number given of each kind, such as BK-2801. Numbers of bookings and guests may have gaps.
CREATE TABLE counters (
  name TEXT    PRIMARY KEY,
  last INTEGER NOT NULL
) WITHOUT ROWID;
INSERT INTO counters (name, last) VALUES ('booking', 2800), ('guest', 0);

CREATE TABLE guests (
  id              TEXT    PRIMARY KEY,
  number          TEXT    NOT NULL UNIQUE,
  name            TEXT    NOT NULL,
  phone           TEXT    NOT NULL,
  email           TEXT    NOT NULL,
  nationality     TEXT    NOT NULL,
  address         TEXT    NOT NULL,
  company         TEXT    NOT NULL,
  company_address TEXT    NOT NULL,
  company_tin     TEXT    NOT NULL,
  tier            TEXT    NOT NULL CHECK (tier IN ('', 'Gold', 'Platinum')),
  is_vip          INTEGER NOT NULL CHECK (is_vip IN (0, 1)),
  allergy         TEXT    NOT NULL,
  -- For finding someone again: small letters, and the last ten digits, so 0803... and +234 803... are the same.
  name_key        TEXT    NOT NULL,
  phone_key       TEXT    NOT NULL,
  version         INTEGER NOT NULL DEFAULT 1,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX guests_name ON guests (name_key, id);

CREATE TABLE guest_notes (
  id         TEXT    PRIMARY KEY,
  guest_id   TEXT    NOT NULL REFERENCES guests (id),
  text       TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT    NOT NULL REFERENCES staff (id)
);
CREATE INDEX guest_notes_guest ON guest_notes (guest_id);

-- A booking and the stay it becomes are one record (section 5.2).
CREATE TABLE bookings (
  id           TEXT    PRIMARY KEY,
  number       TEXT    NOT NULL UNIQUE,
  guest_id     TEXT    NOT NULL REFERENCES guests (id),
  status       TEXT    NOT NULL CHECK (status IN ('confirmed', 'in house', 'departed', 'cancelled', 'no show')),
  -- The type booked. The nights have the type of the room itself.
  room_type_id TEXT    NOT NULL REFERENCES room_types (id),
  rate_plan_id TEXT    NOT NULL REFERENCES rate_plans (id),
  -- The days agreed with the guest. room_nights says which nights hold a room.
  arrival      TEXT    NOT NULL,
  departure    TEXT    NOT NULL,
  adults       INTEGER NOT NULL CHECK (adults >= 1),
  children     INTEGER NOT NULL CHECK (children >= 0),
  source       TEXT    NOT NULL,
  eta          TEXT    NOT NULL,
  requests     TEXT    NOT NULL,
  -- Set when the dates were changed too late to cancel for free: the highest first-night rate at such a change.
  -- It is never cleared, so moving the dates cannot take the cancellation fee away.
  late_rate_kobo INTEGER CHECK (late_rate_kobo >= 0),
  version      INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL,
  created_by   TEXT    NOT NULL REFERENCES staff (id),
  updated_at   INTEGER NOT NULL,
  CHECK (departure > arrival)
);
CREATE INDEX bookings_arrival ON bookings (arrival, id);
CREATE INDEX bookings_guest ON bookings (guest_id);

-- The price as it was when the booking was made, before tax.
CREATE TABLE booking_extras (
  booking_id TEXT    NOT NULL REFERENCES bookings (id),
  position   INTEGER NOT NULL,
  name       TEXT    NOT NULL,
  price_kobo INTEGER NOT NULL CHECK (price_kobo >= 0),
  per        TEXT    NOT NULL CHECK (per IN ('stay', 'night', 'trip')),
  PRIMARY KEY (booking_id, position)
) WITHOUT ROWID;

-- A booking that never became a stay.
CREATE TABLE booking_endings (
  booking_id TEXT    PRIMARY KEY REFERENCES bookings (id),
  reason     TEXT    NOT NULL,
  -- By the hotel's terms at that moment, and the part of it the guest had paid. Both with tax.
  fee_kobo   INTEGER NOT NULL CHECK (fee_kobo >= 0),
  kept_kobo  INTEGER NOT NULL CHECK (kept_kobo BETWEEN 0 AND fee_kobo),
  ended_at   INTEGER NOT NULL,
  ended_by   TEXT    NOT NULL REFERENCES staff (id)
) WITHOUT ROWID;

-- The smallest money records a deposit and a fee need. Part 7 adds who pays, receipts, refunds and the rest.
-- Nothing here is ever changed or removed: a mistake is put right with a new row.
CREATE TABLE folios (
  id         TEXT    PRIMARY KEY,
  number     TEXT    NOT NULL UNIQUE,
  booking_id TEXT    NOT NULL REFERENCES bookings (id),
  created_at INTEGER NOT NULL
);
CREATE INDEX folios_booking ON folios (booking_id);

CREATE TABLE folio_entries (
  id            TEXT    PRIMARY KEY,
  folio_id      TEXT    NOT NULL REFERENCES folios (id),
  kind          TEXT    NOT NULL CHECK (kind IN ('cancellation fee', 'no-show fee', 'vat')),
  -- For tax: the entry it is the tax of.
  of_entry_id   TEXT    REFERENCES folio_entries (id),
  amount_kobo   INTEGER NOT NULL,
  business_date TEXT    NOT NULL,
  created_at    INTEGER NOT NULL,
  created_by    TEXT    NOT NULL REFERENCES staff (id),
  CHECK ((kind = 'vat') = (of_entry_id IS NOT NULL))
);
CREATE INDEX folio_entries_folio ON folio_entries (folio_id);

CREATE TABLE payments (
  id            TEXT    PRIMARY KEY,
  amount_kobo   INTEGER NOT NULL CHECK (amount_kobo > 0),
  method        TEXT    NOT NULL CHECK (method IN ('cash', 'card', 'transfer')),
  reference     TEXT    NOT NULL,
  business_date TEXT    NOT NULL,
  created_at    INTEGER NOT NULL,
  created_by    TEXT    NOT NULL REFERENCES staff (id)
);

-- What each payment was for. The parts add up to the payment.
CREATE TABLE payment_allocations (
  payment_id  TEXT    NOT NULL REFERENCES payments (id),
  folio_id    TEXT    NOT NULL REFERENCES folios (id),
  amount_kobo INTEGER NOT NULL CHECK (amount_kobo > 0),
  PRIMARY KEY (payment_id, folio_id)
) WITHOUT ROWID;
CREATE INDEX payment_allocations_folio ON payment_allocations (folio_id);

-- Made again with a reference to the booking. It was empty: until now nothing could make a booking.
DROP TABLE room_nights;
CREATE TABLE room_nights (
  booking_id   TEXT    NOT NULL REFERENCES bookings (id),
  night        TEXT    NOT NULL,
  -- The room's own type once there is a room. Before that, the type booked.
  room_type_id TEXT    NOT NULL REFERENCES room_types (id),
  room_id      TEXT    REFERENCES rooms (id),
  -- Agreed when the night was booked, before tax.
  rate_kobo    INTEGER NOT NULL CHECK (rate_kobo >= 0),
  -- 1 while the row holds a room. A guest may owe a night whose room is free again.
  occupies     INTEGER NOT NULL CHECK (occupies IN (0, 1)),
  charge       TEXT    NOT NULL CHECK (charge IN ('planned', 'posted', 'dropped')),
  PRIMARY KEY (booking_id, night)
) WITHOUT ROWID;
-- Nobody shares a room by mistake, whatever the code above does.
CREATE UNIQUE INDEX room_nights_room ON room_nights (room_id, night) WHERE occupies = 1 AND room_id IS NOT NULL;
CREATE INDEX room_nights_count ON room_nights (night, room_type_id) WHERE occupies = 1;
