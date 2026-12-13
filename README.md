# Concert Ticket Booking

A concert ticket booking app: view the tickets left in each tier, pick quantities, and book them in one request. Two buyers can never get the same ticket, and a repeated request never books twice.

**Stack:** React + TypeScript (Vite) client, Node.js + TypeScript (Express) API, PostgreSQL.

- `client/` is the React app: the availability list and the booking form.
- `server/src/` is the Express API.
- `server/db/schema.sql` has the tables and seed data, loaded when the database is first created.
- `server/test/` has the concurrency and idempotency tests.
- `server/scripts/benchmark.ts` measures booking response times.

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

### Running the benchmark

```sh
npm run bench
```

This makes 1,000 bookings, 50 at a time, and prints the response-time percentiles. Like the tests, it uses the app's database and **deletes all bookings**.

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

`Idempotency-Key` is required. It is a UUID chosen by the client for this booking attempt. Sending the same key again returns the result of the first request instead of booking again.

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

1. Buyer A starts a transaction and locks ticket 10, the last VIP ticket.
2. Buyer B starts a transaction and runs the same query. Ticket 10 is locked, so it is skipped. The query returns 0 rows where 1 was wanted, the transaction rolls back, and B gets `409`.
3. A's payment succeeds. Ticket 10 is assigned to A's booking and the transaction commits.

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

So every timing is covered. If A is still booking the ticket when B reaches it, A's lock makes B skip the row. If A has already committed, the re-check makes B read the current version and drop the row.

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

## Idempotency and retries

A client cannot always tell whether its booking went through. The response can be lost on a bad connection, the request can time out, or the user can press the button twice. If the client simply sends the request again, the customer could be booked and charged twice.

To make a repeat safe, every booking request carries an `Idempotency-Key` header: a UUID that identifies one booking attempt. The server does the work for a key once, and answers any repeat of that key with the result of the first request.

### How the server uses the key

The `bookings` table has a unique constraint on `(user_id, idempotency_key)`. Before the booking transaction locks any tickets, it claims the key by inserting the booking row:

```sql
INSERT INTO bookings (user_id, idempotency_key, status, total_cents)
VALUES ($1, $2, 'pending', $3)
ON CONFLICT (user_id, idempotency_key) DO NOTHING
RETURNING id
```

- **A row comes back.** The key is new, and the booking continues.
- **No row comes back.** The key has been used. The server reads the booking stored under it and returns that result. It does not lock tickets or take payment.
- **Two requests with the same key arrive together.** The second `INSERT` waits until the first transaction commits or rolls back. Both can never reach the payment step.

The uniqueness is enforced by the database, so it holds with any number of API servers. The key is scoped to the user: the same UUID sent by two different users is two separate attempts.

### What a repeated key returns

It depends on how the first request ended.

- If it was confirmed, the repeat gets `200` with the original booking.
- If the payment failed, the repeat gets `402` again. The payment is not tried a second time.
- If it was sold out (`409`) or invalid (`400`), the repeat is a fresh attempt. Nothing was saved for the key, so there is nothing to repeat.
- If it is still running, the repeat waits for it to finish and then gets one of the answers above.

A failed payment is remembered on purpose. It is a final answer for that key, so a delayed duplicate of the request cannot succeed after the customer has been told the payment failed. To try again, the client sends a new key.

### The request body is not compared

A repeated key returns the original booking **even if the second request has a different body**. The server stores the key and its result, not the request that came with it.

This is the simpler of two options. The stricter one is to store a hash of the request body next to the key and reject a repeat whose body differs, for example with `422`. That catches a client bug where one key is reused for two different orders. I chose the simpler behaviour because the client creates a new key for every attempt, and because the response always describes the booking that actually exists, so the client is never told something untrue.

### How the client chooses keys

The form creates a key when the user presses **Book tickets**. What happens to the key next depends on the answer.

After a definite answer (confirmed, sold out, payment failed or invalid), the key is discarded. The next booking is a new attempt with a new key.

After no answer, or a server error, the key is kept. Whether the booking exists is unknown, so pressing **Book tickets** again sends the same key. If the first request did go through, the user gets that booking back and is not charged twice.

The button is also disabled while a request is in flight, which stops an ordinary double click before it is sent. The key covers the cases the button cannot, such as a lost response.

One consequence follows from the two rules together. Suppose a request ends with no answer, the user changes the selection, and then books again. If the first request had in fact succeeded, the user receives that original booking, not the new selection. The confirmation message shows what the server booked, so it stays accurate, and the user can then make a second booking for anything else.

### Limits

- **Keys are kept forever.** A production system would expire them, for example after 24 hours, and clean up old rows.
- **Only the two final outcomes are stored.** A sold-out answer is not remembered, so a repeat of that key can succeed later if tickets have become available.

### Proof

Two tests in `server/test/` cover this. One sends the same key 10 times at once and checks that exactly one booking exists. The other makes a payment fail, repeats the key with a request that would succeed, and checks that the answer is `402` both times and that no ticket was taken.

## Testing

```sh
npm test
```

There are five tests, all in `server/test/`. They are integration tests: each one starts the real Express app, sends HTTP requests to it, and then checks the rows in the real Postgres database. Nothing is mocked. What is being tested is the database's locking and its unique constraint, and a mocked database would only show that the mock works.

The tests use Node's built-in test runner, so there is no test framework to install. Every test starts from the same state, with all tickets available and no bookings.

1. `booking.test.ts` sends 50 buyers at the same moment for the 10 VIP tickets. Exactly 10 must get `201` and the other 40 `409`, and the database must show 10 tickets booked by 10 different bookings.
2. `quantity.test.ts` sends 20 buyers at the same moment for 3 Front Row tickets each, when only 20 exist. Every confirmed booking must hold exactly 3 tickets, and the number of `201` answers must equal the number of bookings that hold tickets.
3. `multi-tier.test.ts` sells out VIP, then asks for one General Admission ticket and one VIP ticket in a single request. The answer must be `409`, with no General Admission ticket taken and no booking row left behind.
4. `idempotency.test.ts` sends one request 10 times at the same moment with the same key. All 10 answers must carry the same booking id, and the database must hold one booking and one booked ticket.
5. `failure.test.ts` makes a payment fail, then repeats the same key with a request that would otherwise succeed. Both answers must be `402`, the booking must be stored as `failed`, and no ticket may be taken.

The test files run one after another, not in parallel, because they share one database and one port.

A GitHub Actions workflow (`.github/workflows/ci.yml`) runs on every push to `main` and on every pull request. It starts Postgres the same way as the setup steps above, then type-checks the server, lints and builds the client, and runs these tests.

Some things are not covered. The React client has no automated tests and was checked by hand in the browser. The benchmark measures response times on one local machine only, and there is no load test of a production-like setup. The tests also run against the development database, not a separate one, which is why they delete all bookings.

## Design decisions and trade-offs

The assignment is open-ended, so this section lists the choices I made, what I considered instead, and what each choice costs.

### One request does the whole booking

Locking the tickets, taking the payment and confirming the booking all happen in one request and one database transaction. With a simulated payment this is the simplest design that is correct. Either everything commits or nothing does, and there is no half-finished state to clean up.

The alternative is to reserve the tickets in one request and confirm them in a second request once the payment is done. I did not build that because, with a payment that takes no time, it adds a second endpoint, an expiry time and an extra booking state without changing the outcome. The cost of the simple version is that the row locks and a database connection are held while the payment runs. That is harmless here and would matter with a real payment provider.

### Row locks instead of optimistic updates

The other way to prevent double-booking is to skip the lock, attempt the update, and check whether it worked: `UPDATE tickets SET booking_id = ... WHERE id = ... AND booking_id IS NULL`, then try a different ticket if no row changed. This is called optimistic locking, and it works well when conflicts are rare.

Ticket sales are the opposite. When a concert goes on sale, every buyer aims at the same lowest-numbered tickets, most of those updates fail, and the retries add load at the worst moment. With `SKIP LOCKED`, each buyer gets different tickets on the first try.

The cost is the one described under "What this costs" above: a buyer can be told a tier is sold out while its last tickets are locked by a booking that then fails.

### One row per ticket instead of a counter

The simplest correct design has no ticket rows at all, only a number per tier: `UPDATE tiers SET remaining = remaining - 2 WHERE code = 'VIP' AND remaining >= 2`. I did not use it for two reasons. The assignment talks about two users booking "the same ticket", which means tickets are individual things, and a booking should be able to say which ones it holds. Seat numbers would be a natural next column. The second reason is throughput: with a counter, every booking for a tier updates the same row, so they queue one behind another.

Rows cost more than a counter. The availability endpoint has to count them on every request, which is fine for 130 tickets and would need caching for a stadium.

### Plain SQL and Express

I used the `pg` driver with hand-written SQL, not an ORM. The two statements this project depends on are `SELECT ... FOR UPDATE SKIP LOCKED` and `INSERT ... ON CONFLICT DO NOTHING`. An ORM would need its raw-query escape hatch for both, and I wanted a reviewer to see exactly what is sent to the database.

What I gave up is generated types and migrations. Query results are typed by hand, and the schema is a single `schema.sql` that runs when the database is first created, so changing it means recreating the database. A real project would use a migration tool.

For the same reason I chose Express over NestJS. The API has two endpoints, and a larger framework would add more structure than it has code.

### The total is stored on the booking

The server works out the total from the prices in the database and stores it on the booking, in whole cents. The total the form shows is for display only and is never sent. Storing it means a later price change does not rewrite what past customers paid. Cents as integers avoid floating-point rounding.

### Users are a plain id

There is no users table and no authentication, as the assignment allows. A user is whatever string the request sends as `userId`, so anyone can book as anyone. Idempotency keys are scoped to that string. With real authentication the id would come from the session, not the request body.

### The quantity limit is per request

A request can ask for at most 10 tickets per tier. Nothing stops the same user from sending a second request, so this is not a limit per customer. A real limit would count the user's existing tickets inside the booking transaction. The number 10 also lives in two places, the server's validation and the form, and they have to be changed together.

### The client and the API are separate origins

The client calls the API by its full address, and the API allows that one origin through CORS. The alternative was to have the Vite dev server proxy `/api` to the API, which needs no CORS at all. I chose separate origins so the two parts can be deployed independently, with the client's files on a CDN. The cost is one more setting to get right: if the client runs on a different port than the API expects, its requests are blocked.

### One concert

There is no events table. The tiers and tickets belong to a single concert. Supporting several would mean adding an event id to tiers and tickets and to the availability and booking queries. The locking would not change.

## Scaling to production

The app in this repository is one API process and one database on one machine. Nothing in this section is built. It describes how the same design would be run to meet the three targets in the assignment, and what would have to be added.

Three properties of the current design make this possible. The API keeps nothing in memory between requests, so more servers can be added freely. The guarantees against double-booking live in the database, so they hold however many servers there are. And every booking can be retried safely with its idempotency key, which turns most failures into a short delay for the user.

### Availability: 99.99%

Four nines allows about 52 minutes of downtime a year, or roughly 4 minutes a month. That is too little time for a person to notice a failure and repair it, so every recovery has to be automatic.

The API servers would run as several copies spread over at least three availability zones, behind a load balancer that stops sending traffic to a copy that fails its health check. Losing a server or a whole zone then removes capacity but not the service. Two small things are missing for this today: a health endpoint, and a clean shutdown that lets requests in progress finish during a deploy.

The database is the single point of failure and needs the most care. It would run as a primary with a standby in another zone, using synchronous replication, so that a booking the customer was told is confirmed is never lost when the standby takes over. A managed Postgres service provides this with automatic failover. A failover still takes some tens of seconds, and bookings fail during it. This is where idempotency pays off: the client retries with the same key and cannot book twice, whichever database ends up answering.

For the loss of an entire region, a second region would hold a replica that can be promoted. Bookings would still be written in one region at a time. Ticket stock needs a single source of truth, and letting two regions sell the same tickets independently would bring double-booking back.

The client's files would be served from a CDN, so the page loads even when the API is having trouble. The availability list can be served from a cache for a short time if the database is unreachable. Booking cannot, and should fail clearly so the user can try again.

### Scale: 1,000,000 daily users, 50,000 at once

A million users a day is not the hard number. Spread over a day it is a few dozen requests a second. The hard number is the peak: 50,000 people on the page at the moment a concert goes on sale.

Most of them are looking, not buying. If each one refreshes availability every five seconds, that is 10,000 requests a second to an endpoint that currently counts ticket rows on every call. The answer is to cache the result for about a second in Redis, so the database runs that query once a second however many people are watching. A count that is a second old does no harm, because the booking itself is always checked against the database.

Bookings are limited by database connections. Each API process has a pool of 10, and a booking holds one for the length of its transaction. Because the transaction is a few short statements, one connection can serve many bookings a second, and a connection pooler such as PgBouncer in front of Postgres lets many API servers share a few hundred real connections.

That is enough for normal traffic but not for the first seconds of a sale, when tens of thousands of booking requests arrive for a few thousand tickets. A waiting room in front of the API would let users through at a rate the database can serve, with a rate limit per user behind it. Once a tier is sold out, that fact can be cached too, so the requests that are certain to fail never reach the database.

The locking design helps here. Buyers skip each other's locked tickets and do not queue, and the index the lock query uses contains only unsold tickets, so it gets smaller as the sale goes on. Different concerts share no rows at all, so the data could later be split by event across databases without changing the booking logic.

### Performance: booking p95 under 500 ms

Today a booking is one request and one transaction of about eight small statements, each using an index.

`npm run bench` measures it by making 1,000 bookings, 50 at a time. On my machine (an Apple M4 laptop) the results were:

- p50: 13 ms
- p95: 20 ms
- p99: 23 ms
- about 2,500 bookings a second

These numbers come from a local setup that is far from what production would look like. The benchmark, the API and the database all ran on the same machine, with no network between them. There was one API process, a database holding 130 tickets, and a simulated payment that takes no time. So the numbers show only that the booking code itself is fast and uses a small part of the 500 ms budget. They do not show that a production system would meet the target.

In production, three things would push the slowest 5% of requests past the target.

The first is the payment. A real provider takes one to three seconds, and the current design waits for it inside the transaction. Production would split the booking in two, as mentioned under the first design decision. One request reserves the tickets by marking them as held for a few minutes and commits straight away. This is the request the 500 ms target applies to. The customer then pays, and a second request confirms the booking. A ticket whose hold has run out counts as available again, so an abandoned checkout needs no cleanup to stay correct.

The second is waiting for a database connection. When the pool is busy, requests queue, and the queueing time is what shows up in the p95. The pooler and the waiting room keep the pool from filling. A short timeout on getting a connection would make a request fail quickly with a "try again" answer, which the idempotency key makes safe, instead of waiting for seconds.

The third is distance. The assignment says users are spread around the world, and a user far from the database's region can spend 200 to 300 ms on the network alone. Serving the client from a CDN and ending the user's connection at a nearby edge location removes most of the connection setup time. Availability can be answered from a cache in the user's region. The booking still has to travel to the primary region, and it helps that a booking is a single request and not a conversation of several.

Finally, the target has to be measured to be met: response-time percentiles for each endpoint, an alert when the booking p95 gets close to 500 ms, and a load test before a large sale.

## What I'd do next

In rough order of importance:

- Split the booking into a reserve step and a confirm step, so no lock is held while a real payment runs. With a real provider I would also pass the idempotency key on to it, and add a reconciliation job for the case where the server crashes after the customer is charged but before the booking commits.
- Add what the API needs to run behind a load balancer: a health endpoint, a clean shutdown that lets requests in progress finish, and response-time metrics for each endpoint.
- Expire idempotency keys after a day or so, and store a hash of the request body with each key so that a key reused for a different order is rejected.
- Replace the single `schema.sql` with a migration tool, so the schema can change without recreating the database.
- Give the tests their own database, and add tests for the React form.
- Add real users and a ticket limit per customer, then an events table so the app can sell more than one concert.
