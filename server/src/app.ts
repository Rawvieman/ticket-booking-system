import express, { NextFunction, Request, Response } from "express";
import cors from "cors";
import { HttpError } from "./http-error";
import { ticketsRouter } from "./routes/tickets";
import { bookingsRouter } from "./routes/bookings";
import { env } from "./env";

export const app = express();
app.use(cors({ origin: env.CLIENT_ORIGIN }));
app.use(express.json());

app.use("/api/tickets", ticketsRouter);
app.use("/api/bookings", bookingsRouter);

// global error handler, forwards errors thrown or rejected in async route handlers here.
app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  // Middleware errors such as malformed JSON carry their own 4xx status.
  const status = (err as { status?: number })?.status ?? 500;
  if (status >= 500) console.error(err);
  res.status(status).json({
    error: status >= 500 ? "Internal server error" : (err as Error).message,
    issues: err instanceof HttpError ? err.issues : undefined,
  });
});
