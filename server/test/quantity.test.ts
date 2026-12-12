import test from "node:test";
import { book } from "./helpers";
import assert from "node:assert/strict";
import { pool } from "../src/db";

test("20 buyers for 3 Front Row each: nothing oversold, every confirmed booking is complete", async () => {
  const totalBuyers = 20;
  const buyQuantity = 3;
  const statuses = await Promise.all(
    Array.from({ length: totalBuyers }, (_, i) =>
      book({
        userId: `user-${i}`,
        items: [{ tier: "FRONT_ROW", quantity: buyQuantity }],
      }).then((res) => res.status),
    ),
  );
  const confirmed = statuses.filter((x) => x === 201);
  const failed = statuses.filter((x) => x === 409);

  // every response is either 201 or 409
  assert.equal(confirmed.length + failed.length, totalBuyers);
  // at least one request succeeds
  assert.ok(confirmed.length >= 1);
  // same amount of confirmed booking as the requests with 201 should exist on database
  const bookings = await pool.query(
    `SELECT booking_id, count(*)::int AS tickets FROM tickets WHERE tier = 'FRONT_ROW' AND booking_id IS NOT NULL GROUP BY booking_id`,
  );
  assert.equal(confirmed.length, bookings.rowCount);
  // every confirmed booking is complete, should contain 3 tickets
  for (const booking of bookings.rows) {
    assert.equal(booking.tickets, buyQuantity);
  }
});
