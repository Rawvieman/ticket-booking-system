import assert from "node:assert/strict";
import { test } from "node:test";
import { pool } from "../src/db";
import { book } from "./helpers";

test("a booking across tiers is all or nothing, a booking will never be partially filled", async () => {
  // there are 10 vip tickets available, first user books all 10 vip tickets
  const firstUser = await book({
    userId: "user-1",
    items: [{ tier: "VIP", quantity: 10 }],
  }).then((res) => res.status);
  //second user then tries to book 1 vip ticket and 1 GA ticket
  const secondUser = await book({
    userId: "user-2",
    items: [
      { tier: "GA", quantity: 1 },
      { tier: "VIP", quantity: 1 },
    ],
  }).then((res) => res.status);
  // first user successfully books the tickets
  assert.equal(firstUser, 201);
  // the entire request for secondUser should fail with and the request not be partially filled.
  assert.equal(secondUser, 409);
  // no GA tickets in the database should be booked
  const { rowCount } = await pool.query(
    `SELECT id from tickets WHERE tier = 'GA' and booking_id IS NOT NULL`,
  );
  assert.equal(rowCount, 0);
  // no pending booking should exist for the second user
  const bookings = await pool.query(
    `SELECT id FROM bookings WHERE user_id = 'user-2'`,
  );
  assert.equal(bookings.rowCount, 0);
});
