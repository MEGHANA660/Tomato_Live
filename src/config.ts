export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://tomato:tomato@localhost:5432/tomato',
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-secret',
  adminEmail: process.env.ADMIN_EMAIL,
  adminPassword: process.env.ADMIN_PASSWORD,
  webhookSecret: process.env.PAYMENT_WEBHOOK_SECRET ?? 'whsec_aiopen_r2_test',
};

if (process.env.NODE_ENV === 'production' && config.jwtSecret === 'dev-only-secret') {
  throw new Error('JWT_SECRET must be set in production');
}
