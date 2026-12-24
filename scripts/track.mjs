const BASE = 'http://localhost:3000';
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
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

const here = { lat: 10 + Math.random() * 5, lng: 77.59 };
const a = await call('/api/eval/actors', { riders: 1, restaurants: 1, customers: 1, near: here });
const [rider, shop, customer] = [a.riders[0], a.restaurants[0], a.customers[0]];
const move = (d) => call(`/api/riders/${rider.id}/location`, { lat: here.lat + d, lng: here.lng + d }, rider.token);
await move(0);

const order = await call('/api/orders', { restaurant_id: shop.id, total: 100 }, customer.token, { 'idempotency-key': `t${Date.now()}` });
await call(`/api/eval/pay/${order.id}`, {}, customer.token);
const status = (s, who) => call(`/api/orders/${order.id}/status`, { status: s }, who.token);
await status('ACCEPTED', shop);
await status('READY', shop);
await wait(3000);
const { offers } = await call(`/api/riders/${rider.id}/offers`, undefined, rider.token);
await call(`/api/riders/${rider.id}/offers/${offers[0].offer_id}/accept`, {}, rider.token);

// The customer watches live
const stream = await fetch(`${BASE}/api/orders/${order.id}/track`, { headers: { authorization: `Bearer ${customer.token}` } });
const reading = (async () => { for await (const chunk of stream.body) process.stdout.write(Buffer.from(chunk).toString()); })();

await wait(2000); await move(0.002);
await wait(2000); await status('PICKED_UP', rider);
await wait(2000); await move(0.008);
await wait(2000); await status('DELIVERED', rider);
await reading;
console.log('TRACKING WORKING');