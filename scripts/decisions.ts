/**
 * Leva as decisões do usuário de um banco local para outro (por exemplo, da nuvem para o seu
 * computador). Não leva transações: elas vêm do MeuPluggy pelo sync.
 *   npm run decisoes -- exportar decisoes.json
 *   npm run decisoes -- importar decisoes.json     (rode depois do primeiro npm run sync)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { loadConfig } from "../src/config.js";
import { openDb } from "../src/db/db.js";
import * as repo from "../src/db/repo.js";
import { reclassify } from "../src/ledger/rebuild.js";
import type { TxKind } from "../src/domain/types.js";

/** Ajustes guardados em app_setting que valem levar. */
const SETTINGS = ["reserve_cents", "monthly_net_income_cents", "confirmed_recurrences", "fixed_incomes", "one_off_incomes", "kind_rules", "one_off_tx_ids", "pluggy_item_ids", "category_rules", "category_tx"];

interface Decisions {
  version: 1;
  exportedAt: string;
  settings: Record<string, unknown>;
  lockedKinds: { txId: string; kind: TxKind; date: string; description: string }[];
}

const [cmd, file] = process.argv.slice(2);
if ((cmd !== "exportar" && cmd !== "importar") || !file) {
  console.log("Uso: npm run decisoes -- exportar <arquivo.json> | importar <arquivo.json>");
  process.exit(1);
}

const db = await openDb(loadConfig().dataDir);
try {
  if (cmd === "exportar") {
    const settings: Record<string, unknown> = {};
    for (const k of SETTINGS) {
      const v = await repo.getSetting(db, k);
      if (v !== null) settings[k] = v;
    }
    const lockedKinds = (await repo.loadTxs(db))
      .filter((t) => t.kindLocked && !t.removedAt)
      .map((t) => ({ txId: t.id, kind: t.kind, date: t.date, description: t.description }));
    const out: Decisions = { version: 1, exportedAt: new Date().toISOString(), settings, lockedKinds };
    writeFileSync(file, JSON.stringify(out, null, 2));
    console.log(`Exportado: ${Object.keys(settings).length} ajustes e ${lockedKinds.length} tipos fixados em ${file}.`);
  } else {
    const d = JSON.parse(readFileSync(file, "utf8")) as Decisions;
    if (d.version !== 1) throw new Error("Arquivo de decisões de outra versão");
    for (const [k, v] of Object.entries(d.settings)) if (SETTINGS.includes(k)) await repo.setSetting(db, k, v);
    const known = new Set((await repo.loadTxs(db)).map((t) => t.id));
    let applied = 0;
    const missing: string[] = [];
    for (const l of d.lockedKinds) {
      if (!known.has(l.txId)) {
        missing.push(`${l.date} ${l.description}`);
        continue;
      }
      await reclassify(db, { txId: l.txId, kind: l.kind, scope: "one" });
      applied++;
    }
    console.log(`Importado: ${Object.keys(d.settings).length} ajustes e ${applied} tipos fixados.`);
    if (missing.length) console.log(`Não encontradas (rode npm run sync antes e importe de novo): ${missing.join("; ")}`);
  }
} finally {
  await db.close();
}
