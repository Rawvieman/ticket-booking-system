import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { pool } from "../src/db";
import { book } from "./helpers";

test("one key sent 10 times at once creates one booking", async () => {
  const idempotencyKey = randomUUID();
  const requestCount = 10;
  const userId = "user";
  const bookingIds = await Promise.all(
    Array.from({ length: requestCount }, () =>
      book({ userId, items: [{ tier: "VIP", quantity: 1 }] }, idempotencyKey)
        .then((res) => res.json())
        .then((data) => (data as { id: string }).id),
    ),
  );
  // only one booking id is returned on all 10 requests
  assert.equal(new Set(bookingIds).size, 1);

  // check database entry for that user, it should contain only one entry
  const { rows, rowCount } = await pool.query(
    `SELECT id from bookings where user_id = $1`,
    [userId],
  );
  assert.equal(rowCount, 1);
  assert.equal(rows[0].id, bookingIds[0]);

  // only one ticket should have been booked by all 10 requests
  const tickets = await pool.query(
    `SELECT count(booking_id)::int AS booked FROM tickets`,
  );
  assert.equal(tickets.rows[0].booked, 1);
});
