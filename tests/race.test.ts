import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL ??= 'postgres://tomato:tomato@localhost:5432/tomato_test';
const { buildApp } = await import('../src/app.ts');
const { migrate, pool } = await import('../src/infra.ts');
const { recordPing } = await import('../src/modules/locations.ts');
const { offerOrder, acceptOffer } = await import('../src/modules/dispatch.ts');

let app: Awaited<ReturnType<typeof buildApp>>;
before(async () => {
  await migrate();
  app = await buildApp();
});
after(async () => {
  await app.close();
  await pool.end();
});

const post = async (url: string, payload: object, token?: string, headers: Record<string, string> = {}) =>
  (await app.inject({ method: 'POST', url, payload, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } })).json();

// A READY, paid order with two riders nearby, in its own random area
async function readyOrder() {
  const here = { lat: 20 + Math.random() * 30, lng: 77.59 };
  const register = (role: string) =>
    post('/api/auth/register', { role, email: `${role}${Date.now()}${Math.random()}@t.co`, password: 'password123', location: here });
  const [customer, shop, a, b] = [await register('customer'), await register('restaurant'), await register('rider'), await register('rider')];
  await recordPing(a.id, here);
  await recordPing(b.id, here);
  const order = await post('/api/orders', { restaurant_id: shop.id, total: 100 }, customer.token, { 'idempotency-key': `race-${Math.random()}` });
  await pool.query('UPDATE orders SET paid_at=now() WHERE id=$1', [order.id]);
  await post(`/api/orders/${order.id}/status`, { status: 'ACCEPTED' }, shop.token);
  await post(`/api/orders/${order.id}/status`, { status: 'READY' }, shop.token);
  return order.id as string;
}
const offersFor = async (orderId: string) => (await pool.query('SELECT * FROM offers WHERE order_id=$1', [orderId])).rows;

test('10 dispatches at once create only one offer', async () => {
  const orderId = await readyOrder();
  await Promise.allSettled(Array.from({ length: 10 }, () => offerOrder(orderId)));
  assert.equal((await offersFor(orderId)).length, 1);
});

test('10 accepts at once count the order only once', async () => {
  const orderId = await readyOrder();
  await offerOrder(orderId);
  const [offer] = await offersFor(orderId);
  await Promise.allSettled(Array.from({ length: 10 }, () => acceptOffer(offer.rider_id, offer.id)));
  const rider = (await pool.query('SELECT load FROM riders WHERE id=$1', [offer.rider_id])).rows[0];
  assert.equal(rider.load, 1);
});

test('accept after 30 seconds is rejected', async () => {
  const orderId = await readyOrder();
  await offerOrder(orderId);
  const [offer] = await offersFor(orderId);
  await pool.query(`UPDATE offers SET expires_at = now() - interval '1 second' WHERE id=$1`, [offer.id]);
  await assert.rejects(acceptOffer(offer.rider_id, offer.id), { statusCode: 409 });
});
