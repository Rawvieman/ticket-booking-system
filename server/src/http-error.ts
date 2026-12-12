export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    // Optional detail for the client, e.g. zod validation issues.
    public issues?: unknown,
  ) {
    super(message);
  }
}
