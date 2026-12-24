import rateLimit from '@fastify/rate-limit';
import { redis } from './modules/locations.ts';
import { ask, delayReport } from './modules/support.ts';
import { track } from './modules/tracking.ts';
import { enqueueDispatch } from './queue.ts';
import { acceptOffer } from './modules/dispatch.ts';
import { recordPing } from './modules/locations.ts';
import { processPayment, signPayload, verifySignature } from './modules/payments.ts';
import Fastify, { type FastifyRequest } from 'fastify';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { id, pool, tx } from './infra.ts';
import { authenticate, hashPassword, sign, verifyPassword, type Role } from './auth.ts';
import { AppError, errorBody, forbidden } from './errors.ts';
import * as orders from './modules/orders.ts';

const str = { type: 'string', minLength: 1, maxLength: 200 } as const;
const lat = { type: 'number', minimum: -85, maximum: 85 } as const;
const lng = { type: 'number', minimum: -180, maximum: 180 } as const;
const point = { type: 'object', required: ['lat', 'lng'], properties: { lat, lng } } as const;
const obj = (required: string[], properties: object) => ({ type: 'object', required, properties });
const secured = [{ bearer: [] as string[] }];

export async function buildApp(opts: { logger?: boolean } = {}) {
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 64 * 1024, trustProxy: true, });

  await app.register(swagger, {
    openapi: {
      info: { title: 'Tomato Live API', version: '1.0.0' },
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs', uiConfig: { persistAuthorization: true } });
  await app.register(rateLimit, { global: false, redis });

  app.setErrorHandler((err: any, req, reply) => {
    if (err.validation) return reply.code(400).send(errorBody('VALIDATION_ERROR', err.message, err.validation));
    if (err instanceof AppError) return reply.code(err.statusCode).send(errorBody(err.code, err.message, err.details));
    if (err.statusCode >= 400 && err.statusCode < 500) {
      return reply.code(err.statusCode).send(errorBody('BAD_REQUEST', err.message));
    }
    req.log.error(err);
    console.error(err);
    return reply.code(500).send(errorBody('INTERNAL', 'Something went wrong'));
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send(errorBody('NOT_FOUND', 'Route not found')));

  // Validate credentials before body validation, so anonymous callers get 401 and not 400.
  const guard = (...roles: Role[]) => async (req: FastifyRequest) => {
    authenticate(req, ...roles);
  };

  app.get('/health', async () => {
    await pool.query('SELECT 1');
    return { ok: true };
  });

  app.post('/api/auth/register', {
    schema: {
      tags: ['auth'],
      body: obj(['email', 'password', 'role'], {
        email: { ...str, pattern: '^[^@\\s]+@[^@\\s]+$' },
        password: { type: 'string', minLength: 8, maxLength: 200 },
        role: { type: 'string', enum: ['customer', 'restaurant', 'rider'] },
        name: str,
        location: point,
        capacity: { type: 'integer', minimum: 1, maximum: 10 },
      }),
    },
  }, async (req, reply) => {
    const b = req.body as any;
    if (b.role === 'restaurant' && !b.location) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Restaurants need a location');
    }
    const userId = id(b.role.slice(0, 3));
    const hash = await hashPassword(b.password);
    await tx(async (c) => {
      const res = await c.query(
        `INSERT INTO users(id, role, email, password_hash, name, lat, lng) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (email) DO NOTHING`,
        [userId, b.role, b.email.toLowerCase(), hash, b.name ?? null, b.location?.lat ?? null, b.location?.lng ?? null],
      );
      if (!res.rowCount) throw new AppError(409, 'EMAIL_TAKEN', 'Email already registered');
      if (b.role === 'rider') await c.query('INSERT INTO riders(id, capacity) VALUES ($1,$2)', [userId, b.capacity ?? 2]);
    });
    reply.code(201);
    return { id: userId, role: b.role, token: sign({ id: userId, role: b.role }) };
  });

  app.post('/api/auth/login', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: { tags: ['auth'], body: obj(['email', 'password'], { email: str, password: str }) },
  }, async (req) => {
    const { email, password } = req.body as { email: string; password: string };
    const u = (await pool.query('SELECT id, role, password_hash FROM users WHERE email=$1', [email.toLowerCase()])).rows[0];
    if (!u || !(await verifyPassword(password, u.password_hash))) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Wrong email or password');
    }
    return { id: u.id, role: u.role, token: sign(u) };
  });

  app.post('/api/orders', {
    preValidation: guard('customer'),
    schema: {
      tags: ['orders'], security: secured,
      headers: obj(['idempotency-key'], { 'idempotency-key': str }),
      body: obj(['restaurant_id'], {
        restaurant_id: str,
        items: {
          type: 'array', maxItems: 100,
          items: obj(['name'], {
            name: str,
            qty: { type: 'integer', minimum: 1, maximum: 100 },
            price: { type: 'number', minimum: 0, maximum: 1_000_000 },
          }),
        },
        total: { type: 'number', minimum: 0, maximum: 100_000_000 },
        delivery: point,
      }),
    },
  }, async (req, reply) => {
    const actor = authenticate(req, 'customer');
    const { order, replayed } = await orders.createOrder(actor.id, req.headers['idempotency-key'] as string, req.body as orders.NewOrder);
    reply.code(201).header('idempotent-replayed', String(replayed));
    return order;
  });

  app.get('/api/orders/:id', {
    preValidation: guard(),
    schema: { tags: ['orders'], security: secured },
  }, async (req) => {
    const actor = authenticate(req);
    const row = await orders.getOrder((req.params as any).id);
    orders.assertCanView(actor, row);
    return orders.toJson(row);
  });

  app.post('/api/orders/:id/status', {
    preValidation: guard('customer', 'restaurant', 'rider', 'admin'),
    schema: { tags: ['orders'], security: secured, body: obj(['status'], { status: { type: 'string', enum: [...orders.STATUSES] } }) },
  }, async (req) => {
    const order = await orders.changeStatus(authenticate(req), (req.params as any).id, (req.body as any).status);
    if (order.status === 'READY') await enqueueDispatch(order.id);
    return order;
  });

    await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    scope.post('/api/payments/webhook', { schema: { tags: ['payments'] } }, async (req) => {
      const raw = (req.body as Buffer | undefined) ?? Buffer.alloc(0);
      verifySignature(raw, req.headers['x-signature'] as string | undefined);
      let e: any;
      try { e = JSON.parse(raw.toString()); } catch { throw new AppError(400, 'VALIDATION_ERROR', 'Invalid JSON'); }
      if (e?.type !== 'payment.succeeded') return { received: true, ignored: true };
      if (typeof e.id !== 'string' || typeof e.data?.order_id !== 'string' || typeof e.data.amount !== 'number')
        throw new AppError(400, 'VALIDATION_ERROR', 'Missing fields');
      return processPayment(e);
    });
  });

  if (process.env.ENABLE_EVAL_HOOKS === 'true') {
    app.post('/api/eval/actors', {
      schema: {
        tags: ['eval'],
        body: obj(['near'], {
          riders: { type: 'integer', minimum: 0, maximum: 1000 },
          restaurants: { type: 'integer', minimum: 0, maximum: 1000 },
          customers: { type: 'integer', minimum: 0, maximum: 1000 },
          near: point,
          rider_capacity: { type: 'integer', minimum: 1, maximum: 10 },
        }),
      },
    }, async (req) => {
      const b = req.body as any;
      const capacity = b.rider_capacity ?? 2;
      const make = (role: Role, n = 0) => Array.from({ length: n }, () => {
        const uid = id(role.slice(0, 3));
        return { id: uid, token: sign({ id: uid, role }) };
      });
      const riders = make('rider', b.riders);
      const restaurants = make('restaurant', b.restaurants);
      const customers = make('customer', b.customers);
      await tx(async (c) => {
        for (const r of riders) {
          await c.query(`INSERT INTO users(id, role) VALUES ($1,'rider')`, [r.id]);
          await c.query('INSERT INTO riders(id, capacity) VALUES ($1,$2)', [r.id, capacity]);
        }
        for (const r of restaurants) {
          await c.query(`INSERT INTO users(id, role, lat, lng) VALUES ($1,'restaurant',$2,$3)`, [r.id, b.near.lat, b.near.lng]);
        }
        for (const x of customers) await c.query(`INSERT INTO users(id, role) VALUES ($1,'customer')`, [x.id]);
      });
      return { riders: riders.map((r) => ({ ...r, capacity })), restaurants, customers };
    });
    app.post('/api/eval/pay/:orderId', { preValidation: guard('customer'), schema: { tags: ['eval'], security: secured } }, async (req) => {
      const order = await orders.getOrder((req.params as any).orderId);
      orders.assertCanView(authenticate(req, 'customer'), order);
      const raw = JSON.stringify({ id: id('evt'), type: 'payment.succeeded', data: { order_id: order.id, amount: Number(order.total) } });
      const res = await app.inject({ method: 'POST', url: '/api/payments/webhook',
        headers: { 'content-type': 'application/json', 'x-signature': signPayload(raw) }, payload: raw });
      return res.json();
    });
  }
    app.post('/api/riders/:id/location', {
    preValidation: guard('rider'),
    schema: { tags: ['riders'], security: secured, body: point },
  }, async (req, reply) => {
    const actor = authenticate(req, 'rider');
    if (actor.id !== (req.params as any).id) throw forbidden();
    await recordPing(actor.id, req.body as { lat: number; lng: number });
    return reply.code(204).send();
  });
    app.get('/api/riders/:id/offers', { preValidation: guard('rider'), schema: { tags: ['riders'], security: secured } }, async (req) => {
    const actor = authenticate(req, 'rider');
    if (actor.id !== (req.params as any).id) throw forbidden();
    const { rows } = await pool.query(
      `SELECT id AS offer_id, order_id FROM offers WHERE rider_id=$1 AND status='pending' AND expires_at > now()`, [actor.id]);
    return { offers: rows };
  });

  app.post('/api/riders/:id/offers/:offerId/accept', { preValidation: guard('rider'), schema: { tags: ['riders'], security: secured } }, async (req) => {
    const actor = authenticate(req, 'rider');
    if (actor.id !== (req.params as any).id) throw forbidden();
    return acceptOffer(actor.id, (req.params as any).offerId);
  });
  app.get('/api/orders/:id/track', { preValidation: guard(), schema: { tags: ['tracking'], security: secured } }, async (req, reply) => {
    const order = await orders.getOrder((req.params as any).id);
    orders.assertCanView(authenticate(req), order);
    reply.hijack();
    track(order.id, reply.raw);
  });
  app.post('/api/support/ask', {
    preValidation: guard('customer', 'admin'),
    schema: { tags: ['support'], security: secured, body: obj(['question'], { question: str, order_id: str }) },
  }, async (req) => {
    const { question, order_id } = req.body as any;
    return ask(authenticate(req), question, order_id);
  });

  app.get('/api/support/delays', { preValidation: guard('admin'), schema: { tags: ['support'], security: secured } }, async () => delayReport());
  return app;
}
