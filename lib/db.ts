import { Pool, type QueryResult, type QueryResultRow } from 'pg';

declare global {
  // eslint-disable-next-line no-var
  var __cdcPgPool: Pool | undefined;
}

export function hasDatabaseUrl(): boolean {
  return Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim().length > 0);
}

/**
 * Singleton PostgreSQL Pool supporting Supabase and Neon connection strings.
 */
export function getPgPool(): Pool | null {
  if (!hasDatabaseUrl()) return null;

  if (!globalThis.__cdcPgPool) {
    const connectionString = process.env.DATABASE_URL!.trim();
    const isLocal =
      connectionString.includes('localhost') || connectionString.includes('127.0.0.1');

    globalThis.__cdcPgPool = new Pool({
      connectionString,
      max: 5,
      idleTimeoutMillis: 20_000,
      connectionTimeoutMillis: 10_000,
      ssl: isLocal ? undefined : { rejectUnauthorized: false },
    });
  }

  return globalThis.__cdcPgPool;
}

export async function dbQueryStrict<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<QueryResult<T>> {
  const pool = getPgPool();
  if (!pool) {
    throw new Error('DATABASE_URL is not configured');
  }
  return await pool.query<T>(text, params);
}

export async function dbQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<QueryResult<T> | null> {
  const pool = getPgPool();
  if (!pool) return null;
  try {
    return await pool.query<T>(text, params);
  } catch (err) {
    console.warn('[CDC Signal Desk DB Fallback]', err instanceof Error ? err.message : err);
    return null;
  }
}