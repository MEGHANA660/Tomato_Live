# Tomato Live
Order dispatch and live tracking backend (TypeScript, Fastify, PostgreSQL, Redis, BullMQ).

Live: https://tomato-live-ea9f.onrender.com/docs
(Free hosting: the first request can take about 50 s.)

## Setup
```
docker compose up -d
npm install
$env:ENABLE_EVAL_HOOKS="true"
npm run dev
```
Then `npm run demo` in another terminal. Variables are listed in `.env.example`.

## Test logins
Create test users with `POST /api/eval/actors` (returns ids and tokens),
or `POST /api/auth/register` (role: customer, restaurant or rider).

## Live tracking
`GET /api/orders/:id/track` (Server-Sent Events, event `update`:
order_id, status, rider_location, eta_minutes).

## Feature status
Done: auth and roles, order states, idempotent creation, rider location,
dispatch with 30 s offers, live tracking, signed payment webhook,
support answers (rule-based, no AI model yet).

Not done: rate limiting, moving-rider simulator, cancelling open offers
when an order is cancelled.

## AI usage log
Claude wrote most of the code and diagrams. I added the files by hand,
ran and tested them, fixed setup issues and deployed.