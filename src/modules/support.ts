import { pool } from '../infra.ts';
import { notFound } from '../errors.ts';
import type { Actor } from '../auth.ts';
import { assertCanView, getOrder } from './orders.ts';
import { snapshot } from './tracking.ts';

const getEvents = async (orderId: string) =>
  (await pool.query('SELECT type, at FROM order_events WHERE order_id=$1 ORDER BY id', [orderId])).rows as { type: string; at: Date }[];

// Why is it late? Decided by rules from real timestamps.
export function delayReason(o: any, events: { type: string; at: Date }[]) {
  const at = (type: string) => events.find((e) => e.type === type)?.at;
  const over = (since: Date | undefined, min: number) => !!since && Date.now() - since.getTime() > min * 60_000;
  if (o.status === 'CANCELLED') return 'CANCELLED';
  if (o.status === 'PLACED' && !o.paid_at) return over(at('PLACED'), 3) ? 'AWAITING_PAYMENT' : 'NONE';
  if (o.status === 'PLACED') return over(at('PAID'), 3) ? 'RESTAURANT_NOT_ACCEPTED' : 'NONE';
  if (o.status === 'ACCEPTED') return over(at('ACCEPTED'), 20) ? 'KITCHEN_DELAY' : 'NONE';
  if (o.status === 'READY' && o.rider_id) return over(o.assigned_at, 10) ? 'AWAITING_PICKUP' : 'NONE';
  if (o.status === 'READY') return over(at('READY'), 2) ? 'NO_RIDER_AVAILABLE' : 'NONE';
  if (o.status === 'PICKED_UP') return over(at('PICKED_UP'), 25) ? 'SLOW_DELIVERY' : 'NONE';
  return 'NONE';
}

const STATUS_TEXT: Record<string, string> = {
  PLACED: 'is placed and waiting for the restaurant',
  ACCEPTED: 'is being prepared',
  READY: 'is ready and waiting for pickup',
  PICKED_UP: 'is on its way to you',
  DELIVERED: 'has been delivered',
  CANCELLED: 'was cancelled',
};
const REASON_TEXT: Record<string, string> = {
  NONE: 'We see no delay.',
  CANCELLED: 'It will not be delivered.',
  AWAITING_PAYMENT: 'Payment has not arrived.',
  RESTAURANT_NOT_ACCEPTED: 'The restaurant has not accepted it yet.',
  KITCHEN_DELAY: 'The kitchen is taking longer than usual.',
  NO_RIDER_AVAILABLE: 'We are still looking for a rider.',
  AWAITING_PICKUP: 'The rider has not picked it up yet.',
  SLOW_DELIVERY: 'The delivery is taking longer than usual.',
};

// The model may not claim a status that the database does not show.
const CLAIMS: [RegExp, string[]][] = [
  [/\bdelivered\b/i, ['DELIVERED']],
  [/\b(picked up|on (its|the) way|out for delivery)\b/i, ['PICKED_UP', 'DELIVERED']],
  [/\bcancell?ed\b/i, ['CANCELLED']],
  [/\b(being prepared|preparing)\b/i, ['ACCEPTED']],
];
export const isGrounded = (text: string, status: string) =>
  CLAIMS.every(([pattern, allowed]) => !pattern.test(text) || allowed.includes(status));

async function askModel(question: string, facts: object) {
  const messages: any[] = [{ role: 'user', content: question }];
  const call = async (extra: object) => {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: process.env.ANTHROPIC_MODEL ?? 'claude-haiku-5-5',
        max_tokens: 400,
        system: 'You are food delivery support. Use get_order and state only facts from its result. Never guess. Answer in at most three sentences.',
        tools: [{ name: 'get_order', description: 'Real data for this order', input_schema: { type: 'object', properties: {} } }],
        messages,
        ...extra,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`model API ${res.status}: ${await res.text()}`);
    return (await res.json()) as any;
  };
  const first = await call({ tool_choice: { type: 'tool', name: 'get_order' } });
  const uses = first.content.filter((b: any) => b.type === 'tool_use');
  messages.push({ role: 'assistant', content: first.content });
  messages.push({ role: 'user', content: uses.map((u: any) => ({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(facts) })) });
  const second = await call({});
  return second.content.map((b: any) => b.text ?? '').join('').trim();
}

export async function ask(actor: Actor, question: string, orderId?: string) {
  let order;
  if (orderId) {
    order = await getOrder(orderId);
    assertCanView(actor, order);
  } else {
    order = (await pool.query('SELECT * FROM orders WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 1', [actor.id])).rows[0];
    if (!order) throw notFound('Order');
  }
  const facts = { ...(await snapshot(order.id)), delay_reason: delayReason(order, await getEvents(order.id)) };
  const eta = facts.eta_minutes ? ` Expected in about ${facts.eta_minutes} minutes.` : '';
  let answer = `Your order ${STATUS_TEXT[facts.status]}. ${REASON_TEXT[facts.delay_reason]}${eta}`;
  let source = 'template';
  if (process.env.ANTHROPIC_API_KEY) {
    try {
      const text = await askModel(question, facts);
      if (text && isGrounded(text, facts.status)) [answer, source] = [text, 'model'];
    } catch (e) {
      console.error((e as Error).message);
    }
  }
  return { answer, source, ...facts };
}

// For the operations team: which open orders are late, and why
export async function delayReport() {
  const { rows } = await pool.query(`SELECT * FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED') ORDER BY created_at LIMIT 500`);
  const orders = [];
  for (const o of rows) {
    const reason = delayReason(o, await getEvents(o.id));
    if (reason !== 'NONE') orders.push({ order_id: o.id, status: o.status, reason });
  }
  return { orders };
}