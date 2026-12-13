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

## How double-booking is prevented

Every ticket is its own row in the `tickets` table, and a ticket is available while its `booking_id` is empty. Booking a ticket means writing a booking's id into that row.

Double-booking would therefore be two requests that both read the same row as available and both write to it: the second write replaces the first, and two customers are told they hold the same ticket. The API prevents this by locking the rows it is about to sell, inside a database transaction, before it does anything else with them.

### The lock

For each tier in a request, the booking transaction runs this query ([`server/src/routes/bookings.ts`](server/src/routes/bookings.ts), under the comment "Double-booking prevention"):

```sql
SELECT id FROM tickets
WHERE tier = $1 AND booking_id IS NULL
ORDER BY id
LIMIT $2
FOR UPDATE SKIP LOCKED
```

- **`FOR UPDATE`** locks each returned row until the transaction commits or rolls back. No other transaction can lock or change those rows in the meantime.
- **`SKIP LOCKED`** makes a concurrent request pass over rows that another booking has locked and take the next free ones. Buyers do not wait in line behind each other.

The request then compares the number of rows it got with the number it asked for. Fewer rows means the tier cannot be filled: the transaction rolls back and the API answers `409`.

### Two buyers, one ticket left

| | Buyer A | Buyer B |
| --- | --- | --- |
| 1 | Starts a transaction and locks ticket 10, the last VIP ticket. | |
| 2 | | Starts a transaction and runs the same query. Ticket 10 is locked, so it is skipped. The query returns 0 rows where 1 was wanted. The transaction rolls back and B gets `409`. |
| 3 | Payment succeeds. Ticket 10 is assigned to A's booking and the transaction commits. | |

This is the usual case: A is still booking when B arrives, and A's lock protects the ticket.

### When a sale finishes while another query is running

The lock protects a ticket only while its booking is in progress. One timing is left over: A's booking commits, and releases its lock, while B's query is already running. Two facts about Postgres explain why this is a risk, and a third explains why it is safe.

**A lock does not hide a row.** A row lock stops other transactions from locking or changing the row. It does not stop them from reading it. The query above first finds the rows that match its `WHERE` condition, then tries to lock each one. `SKIP LOCKED` applies at that second step.

**A query reads the data as it was when the query started.** When a transaction changes a row, Postgres does not overwrite it. It writes a new version of the row and keeps the old one for as long as a running query may still need it. Each query sees only the versions that were committed at the moment it started. This is what lets reads and writes run at the same time without blocking each other.

Put together, this sequence is possible:

1. A locks ticket 10 and writes a new version of the row, carrying its booking id. Nothing is committed yet.
2. B's query starts. The only committed version of ticket 10 is the old one, so B's query sees the ticket as available.
3. A commits, which releases its lock.
4. B's query tries to lock ticket 10. The row is no longer locked, so `SKIP LOCKED` does not skip it, and the version B sees is still the old, available one.

**Postgres re-checks a row before returning it.** When a `FOR UPDATE` query locks a row, Postgres checks whether a newer committed version of that row exists. If one does, it applies the `WHERE` condition again to the newer version. The current version of ticket 10 has a `booking_id`, so it fails `booking_id IS NULL`. B's query leaves it out and carries on to the next ticket, or returns nothing if there is none.

So every timing is covered:

| When B reaches the ticket, A is | What protects the ticket |
| --- | --- |
| still booking it | A's lock: B skips the row |
| already committed | The re-check: B reads the current version and drops the row |

This is how Postgres behaves at its default isolation level, Read Committed, which the app uses.

### The whole booking is one transaction

Everything a booking does happens in a single transaction: creating the booking row, locking the tickets for every tier, the simulated payment, and assigning the tickets. This gives three guarantees.

- **All or nothing across tiers.** If a request asks for VIP and General Admission and VIP is sold out, the rollback also releases the General Admission tickets it had locked. A booking is never partly filled.
- **A failed payment takes no tickets.** The tickets are only locked during payment, never assigned. When payment fails, the booking is recorded as `failed` and the locks are released, so the tickets are available again.
- **A crash takes no tickets.** If the server stops mid-booking, Postgres rolls the transaction back and releases its locks.

### Why the lock lives in the database

The lock is held by Postgres, not by the Node.js process. Any number of API servers can run side by side and the guarantee is the same, because they all compete for the same row locks. An in-memory lock in the API would stop working as soon as there was a second server.

Bookings also cannot deadlock each other: a booking never waits for another booking's ticket locks, it skips them.

### What this costs

- **A buyer can be told "sold out" slightly early.** While the last tickets of a tier are locked by a booking in progress, other buyers skip them and get `409`. If that booking's payment then fails, the tickets become available again, but the buyers who were turned away are not told.
- **Locks are held during payment.** With the simulated payment this takes milliseconds. A real payment provider takes seconds, and holding row locks and a database connection for that long does not scale.

### Proof

The tests in `server/test/` run these races against the real database: 50 concurrent buyers for 10 VIP tickets, 20 buyers for 3 Front Row tickets each, and a mixed-tier booking where one tier is sold out. With `FOR UPDATE SKIP LOCKED` removed from the query, the first test fails: in a trial run, 46 of the 50 buyers were told they had booked one of the 10 tickets.
