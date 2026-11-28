import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

import * as schema from './schema.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is unset');

/**
 * `max: 4` rather than the default 10. Render's starter Postgres allows a small
 * number of connections and this process shares them with the settler, the
 * indexer and the cron jobs; exhausting the pool is a self-inflicted outage.
 */
export const sql = postgres(url, {
  max: Number(process.env.PG_POOL_MAX ?? 4),
  idle_timeout: 20,
  connect_timeout: 10,
  ssl: url.includes('localhost') ? false : 'require',
});

export const db = drizzle(sql, { schema });

export async function closeDb(): Promise<void> {
  await sql.end({ timeout: 5 });
}
