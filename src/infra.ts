import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { config } from './config.ts';

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 20 });

export const id = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '')}`;

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function migrate() {
  const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(727001)');
    await c.query(sql);
  });
}

export async function logEvent(c: pg.PoolClient, orderId: string, type: string, detail: object = {}) {
  await c.query('INSERT INTO order_events(order_id, type, detail) VALUES ($1,$2,$3)', [orderId, type, detail]);
}
