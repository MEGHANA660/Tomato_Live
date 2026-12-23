import { buildApp } from './app.ts';
import { config } from './config.ts';
import { id, migrate, pool } from './infra.ts';
import { hashPassword } from './auth.ts';
import { startWorker } from './worker.ts';
startWorker();

await migrate();
if (config.adminEmail && config.adminPassword) {
  await pool.query(
    `INSERT INTO users(id, role, email, password_hash) VALUES ($1,'admin',$2,$3) ON CONFLICT (email) DO NOTHING`,
    [id('adm'), config.adminEmail.toLowerCase(), await hashPassword(config.adminPassword)],
  );
}
const app = await buildApp({ logger: process.env.LOG === 'true' });
await app.listen({ port: config.port, host: '0.0.0.0' });
console.log(`listening on :${config.port}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  });
}
