/**
 * Copia o banco local (PGlite, pasta data/cfo) para um Postgres (Neon, Supabase...), com tudo:
 * transações, regras, nomes, metas, limites e histórico de saldo.
 *
 * Uso: DATABASE_URL=postgres://... npm run migrate-db
 *      (a pasta de origem é CFO_DATA_DIR ou data/cfo; --force apaga o que já houver no destino)
 */
import { readFile } from "node:fs/promises";
import { openDb, tablesOf } from "../src/db/db.js";
import { dumpDb, restoreDb } from "../src/vault/vault.js";
import { loadConfig } from "../src/config.js";

const target = process.env.DATABASE_URL;
if (!target) {
  console.error("Defina DATABASE_URL com o endereço do Postgres de destino.");
  process.exit(1);
}
const force = process.argv.includes("--force");
const schema = await readFile(new URL("../db/schema.sql", import.meta.url), "utf8");
const tables = tablesOf(schema);

const src = await openDb(loadConfig().dataDir, "");
const dst = await openDb(undefined, target);

const count = async (table: string) => Number((await dst.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`)).rows[0]!.n);
const busy = (await Promise.all(tables.map(count))).some((n, i) => n > 0 && tables[i] !== "app_setting");
if (busy && !force) {
  console.error("O banco de destino já tem dados. Rode de novo com --force para substituir.");
  process.exit(1);
}

const dump = await dumpDb(src, tables);
await restoreDb(dst, tables, dump);
for (const t of tables) if (dump.tables[t]!.length) console.log(`${t}: ${dump.tables[t]!.length}`);
await src.close();
await dst.close();
console.log("Cópia concluída.");
