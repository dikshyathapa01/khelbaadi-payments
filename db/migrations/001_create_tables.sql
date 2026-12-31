-- Khelbaadi online payments, version 1: holds and bookings.
-- Times are milliseconds since 1970 (UTC instants). Money is in paise.

CREATE TABLE holds (
  id            TEXT PRIMARY KEY,            -- a UUID; also the gateway "receipt" for its order
  slot_id       TEXT NOT NULL,               -- VN-C1-2026-12-19-18
  pitch_id      TEXT NOT NULL,
  phone         TEXT NOT NULL,               -- 10 digits
  name          TEXT NOT NULL,
  amount_paise  INTEGER NOT NULL CHECK (amount_paise > 0),
  state         TEXT NOT NULL DEFAULT 'held'
                CHECK (state IN ('held', 'expired', 'released', 'booked', 'refund_pending', 'refunded', 'cancelled')),
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL
);
-- At most one hold in state 'held' per slot. (A hold whose time is up is moved to 'expired'
-- before a new hold on the same slot is written: see createHold in src/holds.js.)
CREATE UNIQUE INDEX one_held_hold_per_slot ON holds (slot_id) WHERE state = 'held';
CREATE INDEX holds_by_phone ON holds (phone);

CREATE TABLE bookings (
  ref           TEXT PRIMARY KEY,            -- KB-7QX2MD
  hold_id       TEXT NOT NULL UNIQUE REFERENCES holds (id),
  slot_id       TEXT NOT NULL,
  amount_paise  INTEGER NOT NULL CHECK (amount_paise > 0),
  payment_id    TEXT,                        -- the gateway payment that paid for it
  state         TEXT NOT NULL DEFAULT 'confirmed' CHECK (state IN ('confirmed', 'cancelled')),
  created_at    INTEGER NOT NULL,
  cancelled_at  INTEGER
);
-- At most one confirmed booking per slot, whatever the code does.
CREATE UNIQUE INDEX one_confirmed_booking_per_slot ON bookings (slot_id) WHERE state = 'confirmed';
