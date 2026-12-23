import { AppError, notFound } from '../errors.ts';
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
      const asked = await c.query(`SELECT 1 FROM offers WHERE order_id=$1 AND rider_id=$2 AND created_at > now() - interval '90 seconds'`, [orderId, riderId]);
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
export async function acceptOffer(riderId: string, offerId: string) {
  const found = (await pool.query('SELECT order_id FROM offers WHERE id=$1 AND rider_id=$2', [offerId, riderId])).rows[0];
  if (!found) throw notFound('Offer');

  await tx(async (c) => {
    const order = (await c.query('SELECT status, rider_id FROM orders WHERE id=$1 FOR UPDATE', [found.order_id])).rows[0];
    const offer = (await c.query('SELECT status, expires_at <= clock_timestamp() AS late FROM offers WHERE id=$1', [offerId])).rows[0];
    if (offer.status === 'accepted' && order.rider_id === riderId) return; // same rider retrying
    if (offer.status !== 'pending' || offer.late) throw new AppError(409, 'OFFER_EXPIRED', 'Offer no longer available');
    if (order.status !== 'READY' || order.rider_id) throw new AppError(409, 'ORDER_UNAVAILABLE', 'Order cannot be assigned');

    const claimed = await c.query('UPDATE riders SET load = load + 1 WHERE id=$1 AND load < capacity', [riderId]);
    if (!claimed.rowCount) throw new AppError(409, 'CAPACITY_EXCEEDED', 'Rider is full');
    await c.query(`UPDATE offers SET status='accepted' WHERE id=$1`, [offerId]);
    await c.query('UPDATE orders SET rider_id=$2, assigned_at=now() WHERE id=$1', [found.order_id, riderId]);
  });
  return { offer_id: offerId, order_id: found.order_id, status: 'accepted' };
}