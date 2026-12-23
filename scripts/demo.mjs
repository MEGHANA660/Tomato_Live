const BASE = 'http://localhost:3000';
async function call(path, body, token, headers = {}) {
  const res = await fetch(BASE + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  console.log(res.status, path);
  if (!res.ok) throw new Error(text);
  return text ? JSON.parse(text) : null;
}

const run = Date.now();
const here = { lat: 10 + Math.random() * 5, lng: 77.59 };
const register = (role) => call('/api/auth/register', { email: `${role}${run}@test.com`, password: 'password123', role, location: here });

const shop = await register('restaurant');
const customer = await register('customer');
const rider = await register('rider');
await call(`/api/riders/${rider.id}/location`, here, rider.token);

const order = await call('/api/orders', { restaurant_id: shop.id, total: 100 }, customer.token, { 'idempotency-key': `k${run}` });
await call(`/api/eval/pay/${order.id}`, {}, customer.token);
for (const status of ['ACCEPTED', 'READY']) await call(`/api/orders/${order.id}/status`, { status }, shop.token);

await new Promise((done) => setTimeout(done, 3000));
const { offers } = await call(`/api/riders/${rider.id}/offers`, undefined, rider.token);
if (!offers.length) throw new Error('No offer: check the server terminal');
await call(`/api/riders/${rider.id}/offers/${offers[0].offer_id}/accept`, {}, rider.token);
console.log('ALL WORKING');