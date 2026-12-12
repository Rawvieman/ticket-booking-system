import express, { NextFunction, Request, Response } from "express";
import { env } from "./env";
import { ticketsRouter } from "./routes/tickets";

const app = express();
app.use(express.json());

app.use("/api/tickets", ticketsRouter);

// global error handler, forwards errors thrown or rejected in async route handlers here.
app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  // Middleware errors such as malformed JSON carry their own 4xx status.
  const status = (err as { status?: number })?.status ?? 500;
  if (status >= 500) console.error(err);
  res.status(status).json({
    error: status >= 500 ? "Internal server error" : (err as Error).message,
  });
});

app.listen(env.PORT, () => {
  console.log("server listening at:", env.PORT);
});
