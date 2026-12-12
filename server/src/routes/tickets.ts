import { Router } from "express";
import { pool } from "../db";

export const ticketsRouter = Router();

ticketsRouter.get("/", async (_, res) => {
  const { rows } = await pool.query(
    `SELECT t.code, t.name, t.price_cents AS "priceCents", count(k.id)::int AS available FROM tiers t LEFT JOIN tickets k ON k.tier = t.code AND k.booking_id IS NULL GROUP BY t.code ORDER BY t.price_cents DESC`,
  );
  res.json(rows);
});
