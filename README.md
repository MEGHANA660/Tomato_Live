# Tomato Live

Day 1: auth and roles, order creation with Idempotency-Key, order state machine.

## Run
    docker compose up -d
    npm install
    npm start          # http://localhost:3000/docs

## Test
    docker compose exec db createdb -U tomato tomato_test
    npm test

## State machine
PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED. Cancel: customer while PLACED,
restaurant while PLACED or ACCEPTED, admin any time before PICKED_UP.
ACCEPTED requires payment (the webhook arrives on Day 2).
