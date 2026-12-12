# Concert Ticket Booking

A concert ticket booking app: view the tickets left in each tier, pick quantities, and book them in one request. Two buyers can never get the same ticket, and a repeated request never books twice.

**Stack:** React + TypeScript (Vite) client, Node.js + TypeScript (Express) API, PostgreSQL.

| Path | Contents |
| --- | --- |
| `client/` | React app: the availability list and the booking form |
| `server/src/` | Express API |
| `server/db/schema.sql` | Tables and seed data, loaded when the database is first created |
| `server/test/` | Concurrency and idempotency tests |

## Getting started

You need **Node.js 24** and **Docker**. An `.nvmrc` is included, so `nvm use` selects the right Node version. (Vite 8 does not run on Node versions older than 20.19.)

```sh
nvm use
npm install
docker compose up -d                 # Postgres 17 on port 5432, with schema and seed data
cp server/.env.example server/.env
npm run dev                          # API on port 3000, client on port 5173
```

Then open <http://localhost:5173>.

The database starts with 10 VIP, 20 Front Row and 100 General Admission tickets.

### Using the app

- **Booking as** is the mocked user. There is no authentication, so any text works as a user id.
- **Simulate payment failure** makes the next booking fail at the payment step, to show that no tickets are taken when payment fails.

### Running the tests

```sh
npm test
```

The tests need the database running, and they use the same database as the app. **They delete all bookings**, before and after the run.

### Resetting the data

```sh
docker compose down -v && docker compose up -d
```

This recreates the database with every ticket available.

### If something does not work

- **"Could not load tickets" in the browser.** The API only accepts browser requests from `http://localhost:5173`. If that port was taken, Vite starts on another one and the requests are blocked. Free port 5173, or change `CLIENT_ORIGIN` in `server/.env` to the address Vite printed.
- **The API fails to start.** `server/.env` is missing or incomplete. Copy it again from `server/.env.example`.

## API

The API runs at `http://localhost:3000`. All prices are integers in US cents.

### `GET /api/tickets`

Returns each tier with its price and the number of tickets still available.

```json
[
  { "code": "VIP", "name": "VIP", "priceCents": 10000, "available": 10 },
  { "code": "FRONT_ROW", "name": "Front Row", "priceCents": 5000, "available": 20 },
  { "code": "GA", "name": "General Admission", "priceCents": 1000, "available": 100 }
]
```

### `POST /api/bookings`

Books tickets from one or more tiers. The booking is all-or-nothing: if any tier in the request cannot be filled, nothing is booked.

**Header**

| Header | Required | Value |
| --- | --- | --- |
| `Idempotency-Key` | yes | A UUID chosen by the client for this booking attempt. Sending the same key again returns the result of the first request instead of booking again. |

**Body**

| Field | Type | Rules |
| --- | --- | --- |
| `userId` | string | Required, not empty |
| `items` | array | Required, at least one item, each tier at most once |
| `items[].tier` | string | `VIP`, `FRONT_ROW` or `GA` |
| `items[].quantity` | integer | 1 to 10 |
| `simulatePaymentFailure` | boolean | Optional, defaults to `false` |

**Example**

```sh
curl -X POST http://localhost:3000/api/bookings \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"userId":"user-1","items":[{"tier":"VIP","quantity":2},{"tier":"GA","quantity":1}]}'
```

```json
{
  "id": "5d70a57a-aaf4-49b6-8f20-05689f6feb8a",
  "status": "confirmed",
  "totalCents": 21000,
  "tickets": [
    { "id": 1, "tier": "VIP" },
    { "id": 2, "tier": "VIP" },
    { "id": 31, "tier": "GA" }
  ]
}
```

**Responses**

| Status | Meaning |
| --- | --- |
| `201 Created` | The booking is confirmed. The body is the booking shown above. |
| `200 OK` | This `Idempotency-Key` was already used for a confirmed booking. The body is that original booking; nothing new is booked. |
| `400 Bad Request` | The `Idempotency-Key` header is missing or not a UUID, or the body is invalid. |
| `402 Payment Required` | The simulated payment failed. No tickets were booked. Repeating the same key returns `402` again. |
| `409 Conflict` | A requested tier does not have enough tickets left. No tickets were booked. |
| `500 Internal Server Error` | An unexpected error. |

Every error response has the same shape. `issues` is present only for an invalid body, and lists the fields that failed validation.

```json
{ "error": "Selected tickets are no longer available" }
```
