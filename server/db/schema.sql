-- Ticket booking schema and seed data.

CREATE TABLE tiers (
  code        text PRIMARY KEY,
  name        text NOT NULL,
  -- Money is stored as integer cents to avoid floating point rounding.
  price_cents integer NOT NULL CHECK (price_cents > 0)
);

CREATE TABLE bookings (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         text NOT NULL,
  idempotency_key text NOT NULL,
  status          text NOT NULL CHECK (status IN ('pending', 'confirmed', 'failed')),
  total_cents     integer NOT NULL CHECK (total_cents >= 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key)
);

CREATE TABLE tickets (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tier       text NOT NULL REFERENCES tiers (code),
  -- ticket is available if booking_id is not set, set inside the booking transaction while the row is locked, so two transactions can never both claim the same ticket.
  booking_id uuid REFERENCES bookings (id)
);

-- Serves the hot query: "next N available tickets in this tier, in id order".
-- Partial, so it only contains unsold tickets and shrinks as they sell.
CREATE INDEX tickets_available_by_tier ON tickets (tier, id) WHERE booking_id IS NULL;

-- Seed data 
INSERT INTO tiers (code, name, price_cents) VALUES
  ('VIP',       'VIP',               10000),
  ('FRONT_ROW', 'Front Row',          5000),
  ('GA',        'General Admission',  1000);
INSERT INTO tickets (tier) SELECT 'VIP'       FROM generate_series(1, 10);
INSERT INTO tickets (tier) SELECT 'FRONT_ROW' FROM generate_series(1, 20);
INSERT INTO tickets (tier) SELECT 'GA'        FROM generate_series(1, 100);
