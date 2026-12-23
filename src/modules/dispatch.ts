import { id, pool, tx } from '../infra.ts';
import { nearbyRiders } from './locations.ts';

export async function offerOrder(orderId: string) {
  const found = (await pool.query('SELECT pickup_lat, pickup_lng FROM orders WHERE id=$1', [orderId])).rows[0];
  if (!found) return 'Order not found';
  const riders = await nearbyRiders(found.pickup_lat, found.pickup_lng);

  return tx(async (c) => {
    // Lock the order: only one worker can work on it at a time
    const order = (await c.query('SELECT status, rider_id FROM orders WHERE id=$1 FOR UPDATE', [orderId])).rows[0];
    if (order.status !== 'READY' || order.rider_id) return 'Order is not waiting for a rider';

    await c.query(`UPDATE offers SET status='expired' WHERE order_id=$1 AND status='pending' AND expires_at <= now()`, [orderId]);
    const live = await c.query(`SELECT 1 FROM offers WHERE order_id=$1 AND status='pending'`, [orderId]);
    if (live.rowCount) return 'An offer is already waiting';

    for (const riderId of riders) {
      const rider = (await c.query('SELECT load, capacity FROM riders WHERE id=$1 FOR UPDATE SKIP LOCKED', [riderId])).rows[0];
      if (!rider) continue;
      const asked = await c.query('SELECT 1 FROM offers WHERE order_id=$1 AND rider_id=$2', [orderId, riderId]);
      if (asked.rowCount) continue;
      const pending = await c.query(`SELECT 1 FROM offers WHERE rider_id=$1 AND status='pending' AND expires_at > now()`, [riderId]);
      if (rider.load + pending.rows.length >= rider.capacity) continue;

      await c.query(
        `INSERT INTO offers(id, order_id, rider_id, status, expires_at)
         VALUES ($1, $2, $3, 'pending', now() + interval '30 seconds')`,
        [id('ofr'), orderId, riderId],
      );
      return `Offered to ${riderId}`;
    }
    return 'No free rider nearby';
  });
}