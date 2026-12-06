/** Mostra os números do app a partir do banco local sincronizado. Uso: npm run report */
import { loadConfig } from "../src/config.js";
import { openDb } from "../src/db/db.js";
import { loadLedgerData } from "../src/data/load.js";
import { buildDashboard } from "../src/demo/pipeline.js";
import { analyzeCard } from "../src/engines/card.js";
import { formatBRL as f } from "../src/domain/money.js";

const db = await openDb(loadConfig().dataDir);
try {
  // CFO_NOW permite ver o relatório como se fosse outra data (útil para conferir dados antigos).
  const data = await loadLedgerData(db, process.env.CFO_NOW ? new Date(process.env.CFO_NOW) : new Date());
  if (data.txs.length === 0) {
    console.log("Banco vazio. Rode npm run sync primeiro.");
    process.exit(0);
  }
  for (const w of data.warnings) console.log(`Aviso: ${w}`);
  const d = buildDashboard(data);
  const l = d.livre;
  console.log(`\nDados até ${d.data.lastSyncAt ?? "?"}`);
  console.log(`Livre para decidir: ${f(l.free)}  (menor saldo ${f(l.lowest.balance)} em ${l.lowest.date}, reserva ${f(d.data.reserve)})`);
  console.log(`  saldo em conta ${f(d.built.input.liquidBalance)} − obrigações ${f(l.obligations)} + receitas confirmadas ${f(l.confirmedIncome)} − variável P80 ${f(l.variableTotal)} [${l.variableMethod}]`);
  console.log(`Patrimônio líquido ${f(d.worth.net)} (bruto ${f(d.worth.gross)}, dívidas ${f(d.worth.liabilities)})`);
  console.log("\nMeses:");
  for (const m of d.months) console.log(`  ${m.month}  receita ${f(m.income)}  gasto ${f(m.spent)}  poupança ${m.savingsRate === null ? "-" : (m.savingsRate * 100).toFixed(1).replace(".", ",") + "%"}`);
  console.log("\nCartões:");
  for (const a of data.accounts.filter((x) => x.type === "credit_card")) {
    // O mesmo ciclo que entra no Livre (já com a dívida do banco quando as compras não a explicam).
    const cycle = data.cards.find((x) => x.accountId === a.id);
    const c = analyzeCard(a.id, data.txs, data.bills, data.today, null);
    console.log(`  ${a.name}: faturas fechadas em aberto ${c.closedUnpaid.map((b) => `${f(b.outstanding ?? b.total)} vence ${b.dueDate}`).join(", ") || "nenhuma"}; ciclo aberto ${cycle?.unbilled === undefined ? "?" : f(cycle.unbilled)} vence ${cycle?.nextDueDate ?? c.cycle.nextDueDate}; ${c.futureInstallments.length} parcelas futuras`);
  }
  console.log("\nReceitas fixas (último dia útil do mês):");
  if (data.fixedIncomes.length === 0) console.log('  nenhuma. Cadastre com: npm run config -- salario 5000 "empresa exemplo"');
  for (const fi of data.fixedIncomes) {
    const next = d.built.input.scheduled.filter((s) => s.id.startsWith(`fix:${fi.key}:`)).map((s) => s.date);
    console.log(`  ${fi.label}  ${f(fi.amount)}  próximas ${next.join(", ") || "nenhuma no horizonte"}`);
  }
  for (const o of data.oneOffIncomes) console.log(`  Avulsa ${o.date}: ${f(o.amount)} (${o.match})${o.replacesFixed ? ", no lugar do salário do mês" : ", além do salário"}`);
  console.log("\nRecorrências detectadas (confirme receitas com: npm run config -- confirmar <chave>):");
  for (const r of d.recurrences) console.log(`  ${r.kind === "income" ? (d.confirmedRecurrences.has(r.key) ? "[confirmada]" : "[a confirmar]") : "           "} ${r.label}  ${f(r.expected)}  próxima ${r.nextDate}  chave: ${r.key}`);
  if (d.pending.length) console.log(`\nPendências: ${d.pending.map((p) => p.title).join("; ")}`);
} finally {
  await db.close();
}
