/**
 * Parte do banco que roda tanto no Node quanto no navegador (modo GitHub Pages): a interface Db,
 * o adaptador do PGlite, o schema e a conversão de tipos. Nada de node:fs nem pg aqui.
 */
import type { PGlite } from "@electric-sql/pglite";

/** O mínimo de Postgres que o app usa. PGlite e um Pool do pg cabem nesta interface. */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  exec(sql: string): Promise<unknown>;
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function wrap(pg: PGlite): Db {
  return {
    query: (sql, params) => pg.query(sql, params) as never,
    exec: (sql) => pg.exec(sql),
    transaction: (fn) =>
      pg.transaction((tx) =>
        fn({
          query: (sql, params) => tx.query(sql, params) as never,
          exec: (sql) => tx.exec(sql),
          transaction: () => Promise.reject(new Error("Transação aninhada não suportada")),
          close: () => Promise.resolve(),
        }),
      ),
    close: () => pg.close(),
  };
}

export const SCHEMA_VERSION = 1;

/** Aplica o schema na primeira abertura. Versões futuras entram aqui como passos numerados. */
export async function migrateWith(db: Db, schemaSql: string): Promise<void> {
  const { rows } = await db.query<{ t: string | null }>("SELECT to_regclass('public.ledger_transaction')::text AS t");
  if (rows[0]?.t) return;
  await db.exec(schemaSql);
  await db.query("INSERT INTO app_setting (key, value) VALUES ('schema_version', $1)", [JSON.stringify(SCHEMA_VERSION)]);
}

/** Tabelas na ordem do schema, que respeita as chaves estrangeiras. */
export const tablesOf = (schemaSql: string) => [...schemaSql.matchAll(/CREATE TABLE (\w+)/g)].map((m) => m[1]!);

/** int8 chega como string, number ou bigint conforme o driver; aqui vira sempre bigint. */
export const big = (v: unknown): bigint => (v === null || v === undefined ? 0n : BigInt(v as string | number | bigint));
export const dateStr = (v: unknown): string | null =>
  v === null || v === undefined ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
