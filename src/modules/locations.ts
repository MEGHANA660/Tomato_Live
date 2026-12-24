import { Redis } from 'ioredis';
export const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');

export async function recordPing(riderId: string, p: { lat: number; lng: number }) {
  await redis.multi().geoadd('riders:geo', p.lng, p.lat, riderId).zadd('riders:seen', Date.now(), riderId).exec();
}

// Nearest first, skipping riders silent for 60 seconds
export async function nearbyRiders(lat: number, lng: number) {
  const ids = (await redis.geosearch('riders:geo', 'FROMLONLAT', lng, lat, 'BYRADIUS', 5000, 'm', 'ASC')) as string[];
  const online: string[] = [];
  for (const id of ids) {
    if (Number(await redis.zscore('riders:seen', id)) >= Date.now() - 60_000) online.push(id);
  }
  return online;
}
export async function getPosition(riderId: string) {
  const [p] = await redis.geopos('riders:geo', riderId);
  return p ? { lat: Number(p[1]), lng: Number(p[0]) } : null;
}