-- Khelbaadi online payments, version 2: orders, payment decisions, refunds and webhook delivery.

CREATE TABLE orders (
  hold_id       TEXT PRIMARY KEY REFERENCES holds (id),
  order_id      TEXT NOT NULL UNIQUE,
  amount_paise  INTEGER NOT NULL CHECK (amount_paise > 0),
  currency      TEXT NOT NULL,
  receipt       TEXT NOT NULL,
  callback_url  TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE payments (
  payment_id    TEXT PRIMARY KEY,
  order_id      TEXT NOT NULL,
  hold_id       TEXT NOT NULL REFERENCES holds (id),
  amount_paise  INTEGER NOT NULL CHECK (amount_paise > 0),
  status        TEXT NOT NULL CHECK (status IN ('captured', 'failed')),
  decision      TEXT NOT NULL CHECK (decision IN ('failed', 'booked', 'refunded')),
  booking_ref   TEXT REFERENCES bookings (ref),
  decided_at    INTEGER NOT NULL
);
CREATE INDEX payments_by_order ON payments (order_id);

CREATE TABLE refunds (
  refund_id         TEXT,
  payment_id        TEXT NOT NULL UNIQUE REFERENCES payments (payment_id),
  idempotency_key   TEXT NOT NULL UNIQUE,
  amount_paise      INTEGER NOT NULL CHECK (amount_paise > 0),
  status            TEXT NOT NULL CHECK (status IN ('requested', 'processed')),
  requested_at      INTEGER NOT NULL,
  processed_at      INTEGER
);
CREATE UNIQUE INDEX refund_gateway_id_unique ON refunds (refund_id) WHERE refund_id IS NOT NULL;

CREATE TABLE processed_webhook_events (
  event_id      TEXT PRIMARY KEY,
  event_type    TEXT NOT NULL,
  processed_at  INTEGER NOT NULL
);
