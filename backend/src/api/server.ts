import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import { ZodError } from 'zod';

import { closeDb } from '../db/client.js';
import { registerBoxRoutes } from './routes/boxes.js';
import { registerCertificateRoutes } from './routes/certificates.js';
import { registerDeskRoutes } from './routes/desk.js';
import { registerPublicRoutes } from './routes/public.js';
import { registerRedeemRoutes } from './routes/redeem.js';
import { registerVerifyRoutes } from './routes/verify.js';

const app = Fastify({
  logger: {
    level: process.env.LOG_LEVEL ?? 'info',
    // Never log a seed, a secret key or an admin token. The seed chain is the
    // crown jewel: a seed in the logs ahead of its reveal lets anyone holding
    // the logs predict every pending draw.
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers["x-admin-token"]',
        'req.body.serverSeed',
        'req.body.seedRoot',
      ],
      censor: '[redacted]',
    },
  },
  trustProxy: true, // Render terminates TLS upstream
});

await app.register(cors, {
  origin: (process.env.CORS_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  credentials: true,
});

await app.register(rateLimit, {
  max: Number(process.env.RATE_LIMIT_MAX ?? 120),
  timeWindow: '1 minute',
  allowList: (req) => req.url === '/health',
});

/**
 * Admin auth.
 *
 * The admin token is read from the environment on the server and never sent to
 * a browser. It must not be prefixed `VITE_` or `NEXT_PUBLIC_` anywhere: a
 * build-time prefix puts it in the client bundle, where it is public.
 */
function requireAdmin(req: { headers: Record<string, unknown> }): void {
  const expected = process.env.ADMIN_TOKEN;
  if (!expected || expected.length < 24) {
    throw Object.assign(new Error('admin access is not configured'), { statusCode: 503 });
  }
  const given = String(req.headers['x-admin-token'] ?? '');
  // Constant-time-ish: compare lengths first, then every byte.
  if (given.length !== expected.length) {
    throw Object.assign(new Error('unauthorised'), { statusCode: 401 });
  }
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) throw Object.assign(new Error('unauthorised'), { statusCode: 401 });
}

app.decorate('requireAdmin', requireAdmin);

app.get('/health', async () => ({
  ok: true,
  service: 'artefracts-api',
  chain: 'solana',
  cluster: process.env.SOLANA_CLUSTER ?? 'mainnet-beta',
  commit: process.env.RENDER_GIT_COMMIT?.slice(0, 7) ?? 'dev',
  at: new Date().toISOString(),
}));

await registerPublicRoutes(app);
await registerBoxRoutes(app);
await registerCertificateRoutes(app);
await registerDeskRoutes(app);
await registerRedeemRoutes(app);
await registerVerifyRoutes(app);

app.setErrorHandler((err, _req, reply) => {
  // A request that fails validation is the caller's mistake, not ours.
  if (err instanceof ZodError) {
    reply.status(400).send({ error: 'invalid request', fields: err.issues.map((i) => i.path.join('.')) });
    return;
  }
  const status = (err as { statusCode?: number }).statusCode ?? 500;
  if (status >= 500) app.log.error(err);
  // A 5xx message can carry internals — an RPC URL with its API key in the
  // query string, a file path, a seed index. Clients get a constant.
  const message = err instanceof Error ? err.message : 'request failed';
  reply.status(status).send({ error: status >= 500 ? 'internal error' : message });
});

const port = Number(process.env.PORT ?? 3000);
await app.listen({ port, host: '0.0.0.0' });
app.log.info(`artefracts api on :${port}`);

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    app.log.info(`${sig} — closing`);
    await app.close();
    await closeDb();
    process.exit(0);
  });
}

declare module 'fastify' {
  interface FastifyInstance {
    requireAdmin: typeof requireAdmin;
  }
}
