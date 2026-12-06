/**
 * Sincroniza o MeuPluggy com o banco local e imprime o resultado.
 * Uso: npm run sync              (lê o .env; veja .env.example)
 *      npm run sync -- --completo  relê o último ano de todas as contas
 */
import { loadConfig } from "../src/config.js";
import { openDb } from "../src/db/db.js";
import { PluggyClient } from "../src/ingest/pluggy.js";
import { runSync } from "../src/ingest/job.js";
import { resolveCnpjNames } from "../src/ingest/cnpj.js";
import { formatBRL } from "../src/domain/money.js";
import { knownItemIds } from "../src/ingest/items.js";

const cfg = loadConfig();
if (cfg.missing.length) {
  console.error(`Faltam variáveis: ${cfg.missing.join(", ")}. Copie .env.example para .env e preencha.`);
  process.exit(1);
}

const db = await openDb(cfg.dataDir);
try {
  const itemIds = await knownItemIds(db, cfg.itemIds);
  if (itemIds.length === 0) {
    console.error("Nenhum item do MeuPluggy. Conecte pela tela Contas (npm run start) ou preencha PLUGGY_ITEM_IDS no .env.");
    process.exit(1);
  }
  const full = process.argv.includes("--completo");
  if (full) console.log("Leitura completa: o último ano de todas as contas.");
  const r = await runSync({ db, client: new PluggyClient(cfg.clientId, cfg.clientSecret), itemIds, includePending: cfg.includePending, full });
  for (const i of r.items) {
    console.log(
      i.ok
        ? `${i.institution} [${i.status}]: ${i.accounts} contas, ${i.transactionsRead} transações lidas` +
            (i.skippedPending ? `, ${i.skippedPending} pendentes ignoradas` : "") +
            (i.skippedFuture ? `, ${i.skippedFuture} com data futura ignoradas` : "") +
            (i.investments ? `, ${i.investments} investimentos` : "")
        : `${i.itemId}: FALHOU (${i.error})`,
    );
  }
  console.log(
    `Ledger: ${r.inserted} novas, ${r.updated} atualizadas, ${r.markedRemoved} removidas na origem, ${r.restored} restauradas, ${r.ambiguities} pares ambíguos.`,
  );
  for (const c of r.cards) {
    const match =
      c.bankDebt === c.openBills
        ? "bate com as faturas em aberto"
        : `faturas em aberto somam ${formatBRL(c.openBills)}; a diferença é o ciclo aberto e talvez parcelas futuras`;
    console.log(`Cartão ${c.name}: dívida informada pelo banco ${formatBRL(c.bankDebt)}; ${match}. Faturas conhecidas: ${c.billsKnown}.`);
  }
  for (const w of r.warnings) console.log(`Aviso: ${w}`);
  if (process.env.CNPJ_LOOKUP !== "0") {
    const n = await resolveCnpjNames(db);
    if (n.looked || n.waiting)
      console.log(`Nomes fantasia: ${n.looked} consultados, ${n.found} com nome, falhas ${JSON.stringify(n.failed)}, ${n.waiting} esperando nova tentativa.`);
  }
  if (r.items.some((i) => !i.ok)) process.exitCode = 2;
} finally {
  await db.close();
}
