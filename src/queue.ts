import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

export const connection = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
export const queue = new Queue('dispatch', { connection });

export const enqueueDispatch = (orderId: string, delay = 0) =>
  queue.add('dispatch', { orderId }, { delay, attempts: 5, backoff: { type: 'fixed', delay: 2000 }, removeOnComplete: true });