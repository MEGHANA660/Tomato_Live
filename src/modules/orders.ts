import { createHash } from 'node:crypto';
import { id, logEvent, pool, tx } from '../infra.ts';
import type { Actor, Role } from '../auth.ts';
import { AppError, forbidden, notFound } from '../errors.ts';

export const STATUSES = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] as const;
export type Status = (typeof STATUSES)[number];

/** from -> to -> roles allowed. Anything absent is illegal. */
export const TRANSITIONS: Record<Status, Partial<Record<Status, Role[]>>> = {
  PLACED: { ACCEPTED: ['restaurant', 'admin'], CANCELLED: ['customer', 'restaurant', 'admin'] },
  ACCEPTED: { READY: ['restaurant', 'admin'], CANCELLED: ['restaurant', 'admin'] },
  READY: { PICKED_UP: ['rider'], CANCELLED: ['admin'] },
  PICKED_UP: { DELIVERED: ['rider'] },
  DELIVERED: {},
  CANCELLED: {},
};

export const toJson = (o: any) => ({
  id: o.id,
  status: o.status,
  total: Number(o.total),
  customer_id: o.customer_id,
  restaurant_id: o.restaurant_id,
  rider_id: o.rider_id,
  items: o.items,
  delivery: { lat: o.drop_lat, lng: o.drop_lng },
  payment_status: o.paid_at ? 'paid' : 'pending',
  created_at: o.created_at,
});

export function assertCanView(actor: Actor, o: any) {
  const mine =
    actor.role === 'admin' ||
    (actor.role === 'customer' && o.customer_id === actor.id) ||
    (actor.role === 'restaurant' && o.restaurant_id === actor.id) ||
    (actor.role === 'rider' && o.rider_id === actor.id);
  if (!mine) throw forbidden();
}

export async function getOrder(orderId: string) {
  const { rows } = await pool.query('SELECT * FROM orders WHERE id=$1', [orderId]);
  if (!rows[0]) throw notFound('Order');
  return rows[0];
}

export type NewOrder = {
  restaurant_id: string;
  items?: { name: string; qty?: number; price?: number }[];
  total?: number;
  delivery?: { lat: number; lng: number };
};

export async function createOrder(customerId: string, key: string, body: NewOrder) {
  const items = body.items ?? [];
  const priced = items.length > 0 && items.every((i) => i.price !== undefined);
  const computed = priced
    ? Math.round(items.reduce((s, i) => s + i.price! * (i.qty ?? 1), 0) * 100) / 100
    : undefined;
  if (computed !== undefined && body.total !== undefined && Math.abs(computed - body.total) > 0.005) {
    throw new AppError(400, 'VALIDATION_ERROR', 'total does not match the sum of items');
  }
  const total = computed ?? body.total;
  if (total === undefined) throw new AppError(400, 'VALIDATION_ERROR', 'Provide item prices or a total');
  const hash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const orderId = id('ord');

  return tx(async (c) => {
    // A concurrent request with the same key blocks here until the first one commits.
    const claim = await c.query(
      `INSERT INTO idempotency_keys(customer_id, key, request_hash, order_id) VALUES ($1,$2,$3,$4)
       ON CONFLICT DO NOTHING`,
      [customerId, key, hash, orderId],
    );
    if (!claim.rowCount) {
      const prior = (
        await c.query('SELECT request_hash, order_id FROM idempotency_keys WHERE customer_id=$1 AND key=$2', [
          customerId,
          key,
        ])
      ).rows[0];
      if (prior.request_hash !== hash) {
        throw new AppError(409, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency-Key was used with a different request body');
      }
      const existing = await c.query('SELECT * FROM orders WHERE id=$1', [prior.order_id]);
      return { replayed: true, order: toJson(existing.rows[0]) };
    }
    const restaurant = (
      await c.query(`SELECT lat, lng FROM users WHERE id=$1 AND role='restaurant'`, [body.restaurant_id])
    ).rows[0];
    if (!restaurant) throw notFound('Restaurant');
    if (restaurant.lat === null) throw new AppError(409, 'RESTAURANT_UNAVAILABLE', 'Restaurant has no location');
    const drop = body.delivery ?? { lat: restaurant.lat + 0.01, lng: restaurant.lng + 0.01 };
    const { rows } = await c.query(
      `INSERT INTO orders(id, customer_id, restaurant_id, status, items, total, pickup_lat, pickup_lng, drop_lat, drop_lng)
       VALUES ($1,$2,$3,'PLACED',$4,$5,$6,$7,$8,$9) RETURNING *`,
      [orderId, customerId, body.restaurant_id, JSON.stringify(items), total, restaurant.lat, restaurant.lng, drop.lat, drop.lng],
    );
    await logEvent(c, orderId, 'PLACED');
    return { replayed: false, order: toJson(rows[0]) };
  });
}

export async function changeStatus(actor: Actor, orderId: string, to: Status) {
  const order = await tx(async (c) => {
    const o = (await c.query('SELECT * FROM orders WHERE id=$1 FOR NO KEY UPDATE', [orderId])).rows[0];
    if (!o) throw notFound('Order');
    assertCanView(actor, o);
    const allowed = TRANSITIONS[o.status as Status][to];
    if (!allowed) throw new AppError(409, 'ILLEGAL_TRANSITION', `Cannot go from ${o.status} to ${to}`);
    if (!allowed.includes(actor.role)) throw forbidden();
    if (to === 'ACCEPTED' && !o.paid_at) {
      throw new AppError(409, 'PAYMENT_REQUIRED', 'Order cannot be accepted before payment succeeds');
    }
    if (o.rider_id && (to === 'DELIVERED' || to === 'CANCELLED')) {
      await c.query('UPDATE riders SET load = load - 1 WHERE id=$1', [o.rider_id]);
    }
    if (to === 'CANCELLED') {
      await c.query(`UPDATE offers SET status='cancelled' WHERE order_id=$1 AND status IN ('pending','accepted')`, [orderId]);
    }
    const { rows } = await c.query('UPDATE orders SET status=$2 WHERE id=$1 RETURNING *', [orderId, to]);
    await logEvent(c, orderId, to, { by: actor.role });
    return rows[0];
  });

  return toJson(order);
}
