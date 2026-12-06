import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

import { wrap, migrateWith, type Db } from "./core.js";

export { big, dateStr, SCHEMA_VERSION, tablesOf, wrap, type Db } from "./core.js";

/**
 * Postgres de verdade (Neon, Supabase, Render, um Postgres na VM). Usado quando há DATABASE_URL:
 * hospedagens grátis não guardam arquivo em disco, então o banco precisa morar fora delas.
 * Os tipos voltam como no PGlite: int8 e numeric como texto (o app converte com big()), date e
 * timestamptz como Date.
 */
export function wrapPool(pool: pg.Pool): Db {
  const on = (c: pg.PoolClient | pg.Pool) => ({
    query: async <T,>(sql: string, params?: unknown[]) => ({ rows: (await c.query(sql, params as unknown[])).rows as T[] }),
    exec: (sql: string) => c.query(sql),
  });
  return {
    ...on(pool),
    transaction: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const r = await fn({ ...on(client), transaction: () => Promise.reject(new Error("Transação aninhada não suportada")), close: async () => {} } as Db);
        await client.query("COMMIT");
        return r;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  } as Db;
}

export async function openPostgres(url: string): Promise<Db> {
  const local = /@(localhost|127\.0\.0\.1)[:/]|host=\/|sslmode=disable/.test(url);
  const pool = new pg.Pool({
    connectionString: url,
    max: 4,
    idleTimeoutMillis: 30_000,
    // Neon e afins exigem TLS; o certificado deles é público, então a verificação fica ligada.
    ssl: local ? undefined : { rejectUnauthorized: true },
  });
  const db = wrapPool(pool);
  await migrate(db);
  return db;
}

/** Abre o banco: Postgres se houver DATABASE_URL, senão PGlite no diretório. Sem nenhum, em memória (testes). */
export async function openDb(dataDir?: string, databaseUrl: string | undefined = process.env.DATABASE_URL): Promise<Db> {
  if (databaseUrl) return openPostgres(databaseUrl);
  if (dataDir) mkdirSync(dataDir, { recursive: true });
  const pg = dataDir ? new PGlite(dataDir) : new PGlite();
  await pg.waitReady;
  const db = wrap(pg);
  await migrate(db);
  return db;
}

export const readSchema = () => readFile(new URL("../../db/schema.sql", import.meta.url), "utf8");

export async function migrate(db: Db): Promise<void> {
  await migrateWith(db, await readSchema());
}
