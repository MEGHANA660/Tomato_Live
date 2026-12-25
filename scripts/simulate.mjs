// 100 moving riders + 200 orders. Usage: node scripts/simulate.mjs [server-url]
const BASE = process.argv[2] ?? 'http://localhost:3000';
const RIDERS = 100, ORDERS = 200, near = { lat: 12.97, lng: 77.59 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, body, token, headers = {}) {
  const res = await fetch(BASE + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${path} ${text}`);
  return text ? JSON.parse(text) : null;
}

const actors = await call('/api/eval/actors', { riders: RIDERS, restaurants: 5, customers: 20, near, rider_capacity: 2 });
const owners = new Map();  // order id -> riders who accepted it
const load = new Map();    // rider id -> orders held now
let delivered = 0, maxLoad = 0, errors = 0, running = true;
const start = Date.now();

async function rider(r) {
  const pos = { lat: near.lat + (Math.random() - 0.5) * 0.02, lng: near.lng + (Math.random() - 0.5) * 0.02 };
  let lastPing = 0;
  while (running) {
    try {
      if (Date.now() - lastPing >= 5000) {
        pos.lat += (Math.random() - 0.5) * 0.001;
        pos.lng += (Math.random() - 0.5) * 0.001;
        await call(`/api/riders/${r.id}/location`, pos, r.token);
        lastPing = Date.now();
      }
      const { offers } = await call(`/api/riders/${r.id}/offers`, undefined, r.token);
      for (const o of offers) {
        try {
          await call(`/api/riders/${r.id}/offers/${o.offer_id}/accept`, {}, r.token);
        } catch (e) {
          if (e.message.startsWith('409')) continue; // too late, or already full
          throw e;
        }
        owners.set(o.order_id, (owners.get(o.order_id) ?? new Set()).add(r.id));
        load.set(r.id, (load.get(r.id) ?? 0) + 1);
        maxLoad = Math.max(maxLoad, load.get(r.id));
        deliver(r, o.order_id);
      }
    } catch (e) {
      if (++errors <= 5) console.log(e.message);
    }
    await sleep(1000);
  }
}

async function deliver(r, orderId) {
  try {
    await sleep(3000);
    await call(`/api/orders/${orderId}/status`, { status: 'PICKED_UP' }, r.token);
    await sleep(3000);
    load.set(r.id, load.get(r.id) - 1);
    await call(`/api/orders/${orderId}/status`, { status: 'DELIVERED' }, r.token);
    delivered++;
  } catch (e) {
    if (++errors <= 5) console.log(e.message);
  }
}

async function order(i) {
  const customer = actors.customers[i % actors.customers.length];
  const shop = actors.restaurants[i % actors.restaurants.length];
  try {
    const o = await call('/api/orders', { restaurant_id: shop.id, total: 100 }, customer.token, { 'idempotency-key': `sim-${start}-${i}` });
    await call(`/api/eval/pay/${o.id}`, {}, customer.token);
    await call(`/api/orders/${o.id}/status`, { status: 'ACCEPTED' }, shop.token);
    await call(`/api/orders/${o.id}/status`, { status: 'READY' }, shop.token);
  } catch (e) {
    if (++errors <= 5) console.log(e.message);
  }
}

actors.riders.forEach(rider);
await sleep(3000);
for (let i = 0; i < ORDERS; i++) { order(i); await sleep(300); }

while (delivered < ORDERS && Date.now() - start < 240000) {
  console.log(`delivered ${delivered}/${ORDERS}`);
  await sleep(5000);
}
running = false;

const doubles = [...owners.values()].filter((s) => s.size > 1).length;
console.log({ assigned: owners.size, delivered, doubleAssigned: doubles, maxPerRider: maxLoad, errors, seconds: Math.round((Date.now() - start) / 1000) });
console.log(delivered === ORDERS && doubles === 0 && maxLoad <= 2 ? 'SIMULATION PASSED' : 'SIMULATION FAILED');
process.exit(0);
