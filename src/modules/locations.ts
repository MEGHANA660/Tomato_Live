import { Redis } from 'ioredis';

const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');

export async function recordPing(riderId: string, p: { lat: number; lng: number }) {
  await redis.multi()
    .geoadd('riders:geo', p.lng, p.lat, riderId)
    .zadd('riders:seen', Date.now(), riderId)
    .exec();
}