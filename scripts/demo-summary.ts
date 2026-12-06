import { buildDemoData } from "../src/demo/dataset.js";
import { buildDashboard } from "../src/demo/pipeline.js";
import { formatBRL } from "../src/domain/money.js";

const d = buildDashboard(buildDemoData());
const f = formatBRL;
console.log("saldos", Object.fromEntries(Object.entries(d.balances).map(([k, v]) => [k, f(v)])));
console.log("patrimonio", f(d.worth.net), "liquido", f(d.worth.liquid), "passivo", f(d.worth.liabilities));
for (const m of d.months) console.log(m.month, "gasto", f(m.spent), "receita", f(m.income), "taxa", m.savingsRate);
console.log("recorrencias", d.recurrences.map((r) => `${r.label} ${r.period} ${f(r.expected)} conf ${r.confidence}`));
console.log("cartao", d.built.cardObligations.map((c) => ({ billed: f(c.billed), unbilled: f(c.unbilled) })));
console.log("livre", f(d.livre.free), "menor", f(d.livre.lowest.balance), d.livre.lowest.date, "variavel", f(d.livre.variableTotal), d.livre.variableMethod, "obrig", f(d.livre.obligations), "renda", f(d.livre.confirmedIncome));
for (const [k, p] of Object.entries(d.scenarios)) console.log(k, "fim", f(p.days.at(-1)!.balance), "menor", f(p.lowest.balance), p.lowest.date);
console.log("proximos", d.upcoming.map((u) => `${u.date} ${u.label} ${f(u.amount)}`));
console.log("pendencias", d.pending.map((p) => p.title));
console.log("top", d.topMerchants.map((t) => `${t.label} ${f(t.total)}`));
