import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL ??= 'postgres://tomato:tomato@localhost:5432/tomato_test';
const { buildApp } = await import('../src/app.ts');
const { migrate, pool } = await import('../src/infra.ts');

let app: Awaited<ReturnType<typeof buildApp>>;
before(async () => {
  await migrate();
  app = await buildApp();
});
after(async () => {
  await app.close();
  await pool.end();
});

const post = async (url: string, payload: object, token?: string, headers: Record<string, string> = {}) => {
  const res = await app.inject({ method: 'POST', url, payload, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
  return { status: res.statusCode, body: res.json() };
};
const register = async (role: string) =>
  (await post('/api/auth/register', { role, email: `${role}${Date.now()}${Math.random()}@t.co`, password: 'password123', location: { lat: 12.97, lng: 77.59 } })).body;

test('one order per idempotency key, even when requests arrive together', async () => {
  const [c, r] = [await register('customer'), await register('restaurant')];
  const send = (total: number) => post('/api/orders', { restaurant_id: r.id, total }, c.token, { 'idempotency-key': 'k1' });
  const results = await Promise.all(Array.from({ length: 20 }, () => send(100)));
  assert.equal(new Set(results.map((x) => x.body.id)).size, 1);
  assert.equal((await send(999)).status, 409);
});

test('roles, illegal transitions and unpaid accept are rejected', async () => {
  const [c, r] = [await register('customer'), await register('restaurant')];
  const order = (await post('/api/orders', { restaurant_id: r.id, total: 100 }, c.token, { 'idempotency-key': 'k2' })).body;
  const set = (status: string, token: string) => post(`/api/orders/${order.id}/status`, { status }, token);
  assert.equal((await set('ACCEPTED', c.token)).status, 403);
  assert.equal((await set('READY', r.token)).body.error.code, 'ILLEGAL_TRANSITION');
  assert.equal((await set('ACCEPTED', r.token)).body.error.code, 'PAYMENT_REQUIRED');
  await pool.query('UPDATE orders SET paid_at=now() WHERE id=$1', [order.id]);
  assert.equal((await set('ACCEPTED', r.token)).body.status, 'ACCEPTED');
});
