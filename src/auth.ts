import jwt from 'jsonwebtoken';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyRequest } from 'fastify';
import { config } from './config.ts';
import { AppError, forbidden } from './errors.ts';

export type Role = 'customer' | 'restaurant' | 'rider' | 'admin';
export type Actor = { id: string; role: Role };

const scryptAsync = promisify(scrypt) as (p: string, s: Buffer, n: number) => Promise<Buffer>;

export const sign = (actor: Actor) =>
  jwt.sign({ role: actor.role }, config.jwtSecret, { subject: actor.id, expiresIn: '24h', algorithm: 'HS256' });

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scryptAsync(password, salt, 64)).toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(':');
  const actual = await scryptAsync(password, Buffer.from(salt, 'hex'), 64);
  return timingSafeEqual(actual, Buffer.from(hash, 'hex'));
}

export function authenticate(req: FastifyRequest, ...roles: Role[]): Actor {
  const header = req.headers.authorization;
  // EventSource cannot set headers, so ?token= is accepted as well.
  const token = header?.startsWith('Bearer ') ? header.slice(7) : (req.query as { token?: string })?.token;
  if (!token) throw new AppError(401, 'UNAUTHENTICATED', 'Missing bearer token');
  let actor: Actor;
  try {
    const p = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    actor = { id: p.sub!, role: p.role as Role };
  } catch {
    throw new AppError(401, 'UNAUTHENTICATED', 'Invalid or expired token');
  }
  if (roles.length && !roles.includes(actor.role)) throw forbidden();
  return actor;
}
