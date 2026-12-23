const BASE = 'http://localhost:3000';
const RIDERS = 20, ORDERS = 30;

async function call(path, body, token, headers = {}) {
  const res = await fetch(BASE + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${path} ${text}`);
  return text ? JSON.parse(text) : null;
}

const run = Date.now();
const here = { lat: 10 + Math.random() * 5, lng: 77.59 };
const register = (role, n) => call('/api/auth/register', { email: `${role}${n}_${run}@test.com`, password: 'password123', role, location: here });

const shop = await register('restaurant', 0);
const customer = await register('customer', 0);
const riders = [];
for (let i = 0; i < RIDERS; i++) riders.push(await register('rider', i));
const ping = () => Promise.all(riders.map((r) => call(`/api/riders/${r.id}/location`, here, r.token)));
await ping();

await Promise.all(Array.from({ length: ORDERS }, async (_, i) => {
  const order = await call('/api/orders', { restaurant_id: shop.id, total: 100 }, customer.token, { 'idempotency-key': `l${run}_${i}` });
  await call(`/api/eval/pay/${order.id}`, {}, customer.token);
  for (const status of ['ACCEPTED', 'READY']) await call(`/api/orders/${order.id}/status`, { status }, shop.token);
}));

const assigned = new Map();
let doubles = 0;
const start = Date.now();
while (assigned.size < ORDERS && Date.now() - start < 90_000) {
  await ping();
  await Promise.all(riders.map(async (r) => {
    const { offers } = await call(`/api/riders/${r.id}/offers`, undefined, r.token);
    for (const o of offers) {
      try {
        await call(`/api/riders/${r.id}/offers/${o.offer_id}/accept`, {}, r.token);
        if (assigned.has(o.order_id) && assigned.get(o.order_id) !== r.id) doubles++;
        assigned.set(o.order_id, r.id);
      } catch (e) { console.log(e.message); }
    }
  }));
  await new Promise((done) => setTimeout(done, 1000));
}

const loads = riders.map((r) => [...assigned.values()].filter((id) => id === r.id).length);
console.log({ assigned: `${assigned.size}/${ORDERS}`, doubleAssigned: doubles, maxPerRider: Math.max(...loads) });