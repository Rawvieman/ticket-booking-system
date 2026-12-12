import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { pool } from "../src/db";
import { book } from "./helpers";

test("a failed payment releases the tickets, and a replay gets the same 402", async () => {
  const idempotencyKey = randomUUID();
  const userId = "user";
  const first = await book(
    {
      userId,
      items: [{ tier: "VIP", quantity: 1 }],
      simulatePaymentFailure: true,
    },
    idempotencyKey,
  ).then((res) => res.status);

  const second = await book(
    {
      userId,
      items: [{ tier: "VIP", quantity: 1 }],
      simulatePaymentFailure: false,
    },
    idempotencyKey,
  ).then((res) => res.status);

  // both requests return 402
  assert.equal(first, 402);
  assert.equal(second, 402);

  // a failed booking should exist and tickets should not be booked on database for that user
  const bookings = await pool.query(
    `SELECT status FROM bookings WHERE user_id = $1`,
    [userId],
  );
  assert.deepEqual(bookings.rows, [{ status: "failed" }]);
  const tickets = await pool.query(
    `SELECT id from tickets where booking_id IS NOT NULL`,
  );
  assert.equal(tickets.rowCount, 0);
});
