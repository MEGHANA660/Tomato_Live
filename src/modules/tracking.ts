import type { ServerResponse } from 'node:http';
import { getOrder } from './orders.ts';
import { getPosition } from './locations.ts';

type Point = { lat: number; lng: number };

// Straight-line distance in metres
function meters(a: Point, b: Point) {
  const x = (b.lng - a.lng) * 111_320 * Math.cos((a.lat * Math.PI) / 180);
  const y = (b.lat - a.lat) * 110_540;
  return Math.hypot(x, y);
}

export async function snapshot(orderId: string) {
  const o = await getOrder(orderId);
  const rider = o.rider_id ? await getPosition(o.rider_id) : null;
  const pickup = { lat: o.pickup_lat, lng: o.pickup_lng };
  const drop = { lat: o.drop_lat, lng: o.drop_lng };
  const minutes = (m: number) => m / 5.5 / 60; // about 20 km/h
  let eta: number | null = null;
  if (o.status === 'PICKED_UP') eta = Math.ceil(minutes(meters(rider ?? pickup, drop)));
  else if (o.status !== 'DELIVERED' && o.status !== 'CANCELLED') {
    const toShop = rider ? minutes(meters(rider, pickup)) : 5;
    const cooking = o.status === 'READY' ? 0 : 10;
    eta = Math.ceil(Math.max(cooking, toShop) + minutes(meters(pickup, drop)));
  }
  return { order_id: o.id, status: o.status, rider_location: rider, eta_minutes: eta };
}

// Server-Sent Events: check every second, send only when something changed
export function track(orderId: string, res: ServerResponse) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  let last = '';
  const send = async () => {
    try {
      const data = await snapshot(orderId);
      const text = JSON.stringify(data);
      if (res.writableEnded) return;
      if (text !== last) res.write(`event: update\ndata: ${(last = text)}\n\n`);
      if (data.status === 'DELIVERED' || data.status === 'CANCELLED') res.end();
    } catch (e) {
      console.error(e);
    }
  };
  const timer = setInterval(send, 1000);
  res.on('close', () => clearInterval(timer));
  void send();
}