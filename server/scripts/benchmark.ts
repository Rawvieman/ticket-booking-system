import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { app } from "../src/app";
import { pool } from "../src/db";

const PORT = 4001;
const CONCURRENCY = 50;
const ROUNDS = 20; // 20 rounds x 50 buyers = 1,000 timed bookings

async function resetBookings() {
  await pool.query("UPDATE tickets SET booking_id = NULL");
  await pool.query("DELETE FROM bookings");
}

async function timeBooking(userId: string) {
  const start = performance.now();
  const res = await fetch(`http://localhost:${PORT}/api/bookings`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
    },
    body: JSON.stringify({ userId, items: [{ tier: "GA", quantity: 1 }] }),
  });
  await res.arrayBuffer();
  return { ms: performance.now() - start, status: res.status };
}

async function runRound() {
  await resetBookings();
  const start = performance.now();
  const results = await Promise.all(
    Array.from({ length: CONCURRENCY }, (_, i) => timeBooking(`buyer-${i}`)),
  );
  return { results, ms: performance.now() - start };
}

async function main() {
  const server = app.listen(PORT);
  await once(server, "listening");

  // One untimed round first, so opening database connections is not measured.
  await runRound();

  const times: number[] = [];
  let failed = 0;
  let elapsedMs = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const { results, ms } = await runRound();
    elapsedMs += ms;
    for (const result of results) {
      times.push(result.ms);
      if (result.status !== 201) failed++;
    }
  }

  times.sort((a, b) => a - b);
  // The value that the given percentage of requests were at or below.
  const percentile = (p: number) =>
    times[Math.ceil((p / 100) * times.length) - 1].toFixed(1);

  console.log(`${times.length} bookings, ${CONCURRENCY} at a time`);
  console.log(`p50  ${percentile(50)} ms`);
  console.log(`p95  ${percentile(95)} ms`);
  console.log(`p99  ${percentile(99)} ms`);
  console.log(`max  ${percentile(100)} ms`);
  console.log(
    `${Math.round(times.length / (elapsedMs / 1000))} bookings per second`,
  );
  if (failed > 0) {
    console.log(`${failed} requests did not return 201`);
    process.exitCode = 1;
  }

  await resetBookings();
  server.close();
  await pool.end();
}

main();
