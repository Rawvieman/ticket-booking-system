import assert from "node:assert/strict";
import { test } from "node:test";
import { pool } from "../src/db";
import { book } from "./helpers";

test("50 concurrent buyers for 10 VIP tickets: exactly 10 succeed, none is sold twice", async () => {
  const VIP_TICKETS = 10; // seeded in db/schema.sql
  const BUYERS = 50;
  // Each buyer is a different user with their own idempotency key, so the
  // only thing stopping an oversell is the row lock in the booking transaction.
  const statuses = await Promise.all(
    Array.from({ length: BUYERS }, (_, i) =>
      book({
        userId: `buyer-${i}`,
        items: [{ tier: "VIP", quantity: 1 }],
      }).then((res) => res.status),
    ),
  );

  assert.equal(statuses.filter((s) => s === 201).length, VIP_TICKETS);
  assert.equal(statuses.filter((s) => s === 409).length, BUYERS - VIP_TICKETS);

  // The database agrees: every VIP ticket is booked, each by a different booking.
  const { rows } = await pool.query(
    `SELECT count(booking_id)::int AS booked,
            count(DISTINCT booking_id)::int AS bookings
     FROM tickets WHERE tier = 'VIP'`,
  );
  assert.deepEqual(rows[0], { booked: VIP_TICKETS, bookings: VIP_TICKETS });
});
