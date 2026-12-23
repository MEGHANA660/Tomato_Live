import { createHmac, timingSafeEqual } from 'node:crypto';
import { logEvent, tx } from '../infra.ts';
import { config } from '../config.ts';
import { AppError, notFound } from '../errors.ts';

const hmac = (t: string | number, raw: string | Buffer) =>
  createHmac('sha256', config.webhookSecret).update(`${t}.`).update(raw).digest();

export function signPayload(raw: string) {
  const t = Math.floor(Date.now() / 1000);
  return `t=${t},v1=${hmac(t, raw).toString('hex')}`;
}

export function verifySignature(raw: Buffer, header = '') {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/i.exec(header);
  if (!m || !timingSafeEqual(hmac(m[1], raw), Buffer.from(m[2], 'hex')))
    throw new AppError(401, 'INVALID_SIGNATURE', 'Bad signature');
  if (Math.abs(Date.now() / 1000 - Number(m[1])) > 300)
    throw new AppError(401, 'STALE_SIGNATURE', 'Signature too old');
}

export async function processPayment(e: { id: string; data: { order_id: string; amount: number } }) {
  const { order_id, amount } = e.data;
  return tx(async (c) => {
    const fresh = await c.query(
      'INSERT INTO webhook_events(id, order_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [e.id, order_id]);
    if (!fresh.rowCount) return { received: true, duplicate: true };
    const o = (await c.query('SELECT status, total, paid_at FROM orders WHERE id=$1 FOR UPDATE', [order_id])).rows[0];
    if (!o) throw notFound('Order');
    if (Number(o.total) !== amount) throw new AppError(422, 'AMOUNT_MISMATCH', 'Wrong amount');
    if (o.paid_at) return { received: true, duplicate: true };
    if (o.status === 'CANCELLED') {
      await logEvent(c, order_id, 'PAYMENT_AFTER_CANCEL', { refund_required: true });
    } else {
      await c.query('UPDATE orders SET paid_at=now() WHERE id=$1', [order_id]);
      await logEvent(c, order_id, 'PAID', { amount });
    }
    return { received: true, duplicate: false };
  });
}