// Usage: node scripts/webhook-test.mjs [server-url]
import { createHmac } from 'node:crypto';
const BASE = process.argv[2] ?? 'http://localhost:3000';
const SECRET = 'whsec_aiopen_r2_test'; // public test secret from the brief

async function call(path, body, headers = {}) {
  const res = await fetch(BASE + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body,
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

const actors = (await call('/api/eval/actors', JSON.stringify({ riders: 1, restaurants: 1, customers: 1, near: { lat: 12.97, lng: 77.59 }, rider_capacity: 2 }))).data;
const auth = { authorization: `Bearer ${actors.customers[0].token}` };
const order = (await call('/api/orders', JSON.stringify({ restaurant_id: actors.restaurants[0].id, total: 100 }), { ...auth, 'idempotency-key': `wh-${Date.now()}` })).data;

const raw = JSON.stringify({ id: `evt_${Date.now()}`, type: 'payment.succeeded', data: { order_id: order.id, amount: 100 } });
const sign = (secret) => {
  const t = Math.floor(Date.now() / 1000);
  return { 'x-signature': `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}` };
};
const paid = async () => (await call(`/api/orders/${order.id}`, undefined, auth)).data.payment_status;

const fake = await call('/api/payments/webhook', raw, sign('wrong_secret'));
const afterFake = await paid();
const real = await call('/api/payments/webhook', raw, sign(SECRET));
const repeat = await call('/api/payments/webhook', raw, sign(SECRET));
const afterReal = await paid();

console.log('fake   :', fake.status, afterFake);
console.log('real   :', real.status, afterReal);
console.log('repeat :', repeat.status, JSON.stringify(repeat.data));
const ok = fake.status >= 400 && fake.status < 500 && afterFake !== 'paid' && real.status === 200 && repeat.status === 200 && afterReal === 'paid';
console.log(ok ? 'WEBHOOK PASSED' : 'WEBHOOK FAILED');
