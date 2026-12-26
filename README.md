# Tomato Live
A backend for food delivery. It takes orders, finds a nearby rider and lets the customer track the delivery live.

Built with TypeScript, Fastify, PostgreSQL, Redis and BullMQ.

**Live:** https://tomato-live-ea9f.onrender.com/docs
(It runs on free hosting, so the first request can take about 50 seconds.)

## Architecture
![Architecture](docs/architecture.png)

Customers, restaurants and riders talk to one Fastify API. PostgreSQL keeps orders and users. Redis keeps live rider locations and the job queue. A background worker takes jobs from the queue and finds riders, so requests don't wait for dispatch.

### How an order gets a rider
![Dispatch flow](docs/lld-dispatch.png)

When the restaurant marks an order READY, a job is added to the queue. The worker finds nearby riders, locks the order and a rider in the database, and creates an offer that lasts 30 seconds. If the rider accepts in time, the order is theirs. A late accept gets an error (409).

### Data model
![Data model](docs/lld-data.png)

`users` holds every account, and `riders` adds capacity and current load. `orders` is the main table. `offers` records who was asked to deliver. `order_events` keeps the history, `idempotency_keys` stops duplicate orders, and `webhook_events` stops a payment being processed twice.

Trade-offs are explained in [ARCHITECTURE.md](ARCHITECTURE.md).

## Run it on your machine
```
docker compose up -d
npm install
$env:ENABLE_EVAL_HOOKS="true"
npm run dev
```
The `$env:` line is for Windows PowerShell. Settings are listed in `.env.example`.

## Try it
- `npm run demo`: one order from start to rider acceptance
- `node scripts/simulate.mjs`: 100 moving riders and 200 orders
- `npm test`: basic tests

## Test logins
Call `POST /api/eval/actors` to get ready-made riders, restaurants and customers with tokens.
You can also sign up with `POST /api/auth/register` as a customer, restaurant or rider.

## What works
- **Login and roles:** each user can only do what their role allows.
- **Orders:** they move PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED, or get cancelled. Wrong jumps are rejected.
- **No duplicate orders:** repeating a request with the same `Idempotency-Key` returns the same order.
- **Payments:** a signed webhook marks the order paid. A restaurant can't accept an unpaid order.
- **Rider location:** riders send their position. A rider silent for 60 seconds counts as offline.
- **Dispatch:** a background worker offers the order to the nearest free rider within 5 km. The rider has 30 seconds to accept, then it goes to someone else.
- **Safety:** one order never gets two riders, and a rider never goes over capacity.
- **Cancellation:** cancelling an order also cancels its open offer.
- **Live tracking:** `GET /api/orders/:id/track` streams status, rider location and ETA (Server-Sent Events, event `update`).
- **Support:** `POST /api/support/ask` uses Gemini with a tool call on real order data, with a rule-based backup.
- **Rate limiting (bonus):** login allows 10 tries per minute per IP.

## Limitations
- Support answers follow fixed rules. No AI model is connected yet.
- ETA uses straight-line distance.
- Live tracking checks for changes every second.

## AI usage log
I built this with an AI assistant (Claude), which helped with the code, diagrams, docs and explanations.
I added the files by hand, tested each feature, fixed setup issues and deployed it.