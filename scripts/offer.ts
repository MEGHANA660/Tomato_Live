import { pool } from '../src/infra.ts';
import { offerOrder } from '../src/modules/dispatch.ts';
import { redis } from '../src/modules/locations.ts';

console.log(await offerOrder(process.argv[2]));
await pool.end();
redis.disconnect();