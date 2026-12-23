import { Worker } from 'bullmq';
import { offerOrder } from './modules/dispatch.ts';
import { connection, enqueueDispatch } from './queue.ts';

export function startWorker() {
  return new Worker('dispatch', async (job) => {
    const { orderId } = job.data;
    const result = await offerOrder(orderId);
    console.log(orderId, result);
    // Check again after the offer expires, or soon if no rider was free
    if (result.startsWith('Offered')) await enqueueDispatch(orderId, 31_000);
    else if (result === 'No free rider nearby' || result === 'An offer is already waiting') await enqueueDispatch(orderId, 5_000);
  }, { connection: connection.duplicate() });
}