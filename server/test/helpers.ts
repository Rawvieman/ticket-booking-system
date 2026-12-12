import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { after, before, beforeEach } from "node:test";
import { app } from "../src/app";
import { pool } from "../src/db";

const PORT = 4000;
let server: Server;

async function resetBookings() {
  await pool.query("UPDATE tickets SET booking_id = NULL");
  await pool.query("DELETE FROM bookings");
}

before(async () => {
  server = app.listen(PORT);
  await once(server, "listening");
});

// Every test starts with all tickets available and no bookings.
beforeEach(resetBookings);

after(async () => {
  await resetBookings();
  server.close();
  await pool.end();
});

export function book(body: object, idempotencyKey: string = randomUUID()) {
  return fetch(`http://localhost:${PORT}/api/bookings`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(body),
  });
}
