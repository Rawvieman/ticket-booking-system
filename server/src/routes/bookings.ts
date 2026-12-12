import { Router } from "express";
import { z } from "zod";
import { pool } from "../db";
import { HttpError } from "../http-error";

export const bookingsRouter = Router();

// allow booking multiple quantities of multiple tiers at once
const bookingSchema = z.object({
  userId: z.string().min(1),
  items: z
    .array(
      z.object({
        tier: z.enum(["VIP", "FRONT_ROW", "GA"]),
        quantity: z.number().int().min(1).max(10),
      }),
    )
    .min(1)
    .refine(
      (items) => new Set(items.map((i) => i.tier)).size === items.length,
      {
        message: "each tier may appear only once",
      },
    ),
  simulatePaymentFailure: z.boolean().default(false),
});

bookingsRouter.post("/", async (req, res) => {
  // get the idempotency key from header
  const key = z.uuid().safeParse(req.get("Idempotency-Key"));
  if (!key.success) {
    throw new HttpError(400, "Idempotency-Key header must be a UUID");
  }
  const idempotencyKey = key.data;
  const parsed = bookingSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new HttpError(400, "Invalid request", parsed.error.issues);
  }
  const { items, simulatePaymentFailure, userId } = parsed.data;
  const itemCounts = new Map(items.map((x) => [x.tier, x.quantity]));
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    //fetch the users selected tiers for price and calculate the total cost of the booking
    const tiers = await client.query<{
      code: "VIP" | "FRONT_ROW" | "GA";
      price_cents: number;
    }>(`SELECT code, price_cents from tiers where code = ANY($1)`, [
      Array.from(itemCounts.keys()),
    ]);
    // if the selected tiers are not available, we cannot continue with the booking
    if (tiers.rowCount !== items.length) {
      throw new HttpError(400, "Unknown tier in request");
    }
    const totalCents = tiers.rows.reduce(
      (acc, curr) => acc + curr.price_cents * itemCounts.get(curr.code)!,
      0,
    );
    // Idempotency: claim the (user_id, idempotency_key) pair before doing any work.
    // The unique constraint lets exactly one row to be inserted, a retry or double click with the same key gets no row back here.
    // If the first request is still running, this INSERT waits for it to commit or roll back, so two requests with the same key can never both reach the payment step.
    const booking = await client.query<{ id: string }>(
      `INSERT INTO bookings (user_id, idempotency_key, status, total_cents) VALUES ($1, $2, 'pending', $3) ON CONFLICT (user_id, idempotency_key) DO NOTHING RETURNING id`,
      [userId, idempotencyKey, totalCents],
    );
    // No row returned, this key was already used. Return the original result instead of booking again.
    if (booking.rowCount === 0) {
      const existing = await client.query(
        `SELECT id, status, total_cents AS "totalCents" from bookings WHERE idempotency_key = $1 AND user_id = $2`,
        [idempotencyKey, userId],
      );
      if (existing.rowCount === 0) {
        throw new Error("booking not found for used idempotency key");
      }
      await client.query("ROLLBACK");
      if (existing.rows[0].status === "failed") {
        res
          .status(402)
          .json({ error: "Payment failed, no tickets were booked" });
        return;
      }
      const tickets = await client.query(
        `SELECT id, tier FROM tickets where booking_id = $1 ORDER BY id`,
        [existing.rows[0].id],
      );
      res.json({ ...existing.rows[0], tickets: tickets.rows });
      return;
    }
    const bookingId = booking.rows[0].id;
    // if exactly one row is returned the booking was created successfully and idempotency key has not been used yet so continue with the booking
    // Double-booking prevention: lock the tickets we are about to sell.
    // FOR UPDATE takes a row lock on each selected ticket, and holds until this
    // transaction commits or rolls back. No other transaction can lock or update
    // those rows meanwhile, so two bookings can never claim the same ticket.
    // SKIP LOCKED makes concurrent buyers pass over rows that are already locked
    // and take the next free ones, instead of queueing behind this transaction.
    const selectedTicketIds: number[] = [];
    //collect the ids of the locked rows
    for (const [item, count] of itemCounts) {
      const selectedTickets = await client.query<{ id: number }>(
        `SELECT id from tickets WHERE tier = $1 and booking_id IS NULL order by id LIMIT $2 FOR UPDATE SKIP LOCKED`,
        [item, count],
      );
      // Fewer rows than requested: the tier is sold out, or its remaining tickets
      // are locked by bookings in progress. Throwing rolls back the whole
      // transaction, including the pending booking and tickets locked for other tiers.
      if (selectedTickets.rowCount !== count) {
        throw new HttpError(409, "Selected tickets are no longer available");
      }
      selectedTicketIds.push(...selectedTickets.rows.map((x) => x.id));
    }
    // we have ids of the locked tickets now continue to payment

    // Payment failed: record the outcome and commit. The tickets were only locked,
    // never assigned, so the commit releases them back. Keeping the failed
    // booking means a retry with the same key gets the same answer.
    if (simulatePaymentFailure) {
      await client.query(
        `UPDATE bookings SET status = 'failed' WHERE id = $1`,
        [bookingId],
      );
      await client.query("COMMIT");
      res.status(402).json({ error: "Payment failed, no tickets were booked" });
      return;
    }
    // Payment succeeded: assign the locked tickets to this booking. They stop
    // matching "booking_id IS NULL", so they no longer appear as available.
    const tickets = await client.query(
      `UPDATE tickets SET booking_id = $1 where id = ANY($2) RETURNING id, tier`,
      [bookingId, selectedTicketIds],
    );
    const confirmed = await client.query(
      `UPDATE bookings SET status = 'confirmed' WHERE id = $1 RETURNING id, status, total_cents AS "totalCents"`,
      [bookingId],
    );

    await client.query("COMMIT");
    res.status(201).json({ ...confirmed.rows[0], tickets: tickets.rows });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});
