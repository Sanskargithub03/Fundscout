import pg from 'pg';
import { config } from './config.js';

// Return numeric as JS number (amounts are well within double precision for this domain), dates as strings.
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
pg.types.setTypeParser(1082, (v) => v); // date -> 'YYYY-MM-DD'

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });

export type Q = { query: pg.Pool['query'] };

export async function q<T = any>(text: string, params: unknown[] = [], client: Q = pool): Promise<T[]> {
  const r = await client.query(text, params as any[]);
  return r.rows as T[];
}

export async function one<T = any>(text: string, params: unknown[] = [], client: Q = pool): Promise<T | undefined> {
  const rows = await q<T>(text, params, client);
  return rows[0];
}

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
