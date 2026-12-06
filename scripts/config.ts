/**
 * Ajustes do usuário guardados no banco local.
 *   npm run config -- reserva 10000          reserva mínima em reais
 *   npm run config -- renda 6800             renda líquida mensal (para o custo em dias)
 *   npm run config -- confirmar <chave>      marca uma receita recorrente como certa
 *   npm run config -- desconfirmar <chave>
 *   npm run config -- salario 5000 "empresa exemplo"   receita fixa no último dia útil do mês;
 *                                                    o texto identifica o crédito no extrato
 *   npm run config -- sem-salario "empresa exemplo"
 *   npm run config -- avulsa 2026-12-17 10000 "empresa exemplo"   pagamento do mês fora do padrão:
 *                    substitui o salário de mesmo texto naquele mês; com --soma, entra além dele
 *   npm run config -- sem-avulsa 2026-12-17 "empresa exemplo"
 */
import { loadConfig } from "../src/config.js";
import { openDb } from "../src/db/db.js";
import { getSetting, setSetting } from "../src/db/repo.js";
import { SETTING_ONE_OFF_INCOMES, SETTING_CONFIRMED, SETTING_FIXED_INCOMES, SETTING_INCOME, SETTING_RESERVE } from "../src/data/load.js";
import { parseCents } from "../src/domain/money.js";

const [cmd, arg, ...rest] = process.argv.slice(2);
type StoredFixed = { key: string; label: string; amount: string; rule: "last_business_day"; match: string };
const db = await openDb(loadConfig().dataDir);
try {
  const money = (s: string | undefined) => parseCents((s ?? "").replace(/\./g, "").replace(",", ".")).toString();
  if (cmd === "reserva") await setSetting(db, SETTING_RESERVE, money(arg));
  else if (cmd === "renda") await setSetting(db, SETTING_INCOME, money(arg));
  else if (cmd === "salario" || cmd === "sem-salario") {
    const match = (cmd === "salario" ? rest.join(" ") : [arg, ...rest].join(" ")).trim().toLowerCase();
    if (match.length < 4) throw new Error('Informe o texto que identifica o crédito no extrato, por exemplo: salario 5000 "empresa exemplo"');
    const key = match.replace(/[^a-z0-9]+/g, "-");
    const cur = ((await getSetting<StoredFixed[]>(db, SETTING_FIXED_INCOMES)) ?? []).filter((f) => f.key !== key);
    if (cmd === "salario") cur.push({ key, label: `Salário (${match})`, amount: money(arg), rule: "last_business_day", match });
    await setSetting(db, SETTING_FIXED_INCOMES, cur);
  } else if (cmd === "avulsa" || cmd === "sem-avulsa") {
    const date = arg ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Data no formato AAAA-MM-DD, por exemplo: avulsa 2026-12-17 10000 "empresa exemplo"');
    const add = rest.includes("--soma");
    const words = rest.filter((w) => w !== "--soma");
    const value = cmd === "avulsa" ? words.shift() : undefined;
    const match = words.join(" ").trim().toLowerCase();
    if (match.length < 4) throw new Error("Informe o texto que identifica o crédito no extrato");
    const key = `${date}-${match.replace(/[^a-z0-9]+/g, "-")}`;
    type StoredOneOff = { key: string; date: string; amount: string; label: string; match: string; replacesFixed: boolean };
    const cur = ((await getSetting<StoredOneOff[]>(db, SETTING_ONE_OFF_INCOMES)) ?? []).filter((f) => f.key !== key);
    if (cmd === "avulsa") cur.push({ key, date, amount: money(value), label: `Receita avulsa (${match})`, match, replacesFixed: !add });
    await setSetting(db, SETTING_ONE_OFF_INCOMES, cur);
  } else if (cmd === "confirmar" || cmd === "desconfirmar") {
    if (!arg) throw new Error("Informe a chave mostrada em npm run report");
    const cur = new Set((await getSetting<string[]>(db, SETTING_CONFIRMED)) ?? []);
    if (cmd === "confirmar") cur.add(arg);
    else cur.delete(arg);
    await setSetting(db, SETTING_CONFIRMED, [...cur]);
  } else {
    console.log('Comandos: reserva <valor> | renda <valor> | salario <valor> "<texto do extrato>" | sem-salario "<texto>" | confirmar <chave> | desconfirmar <chave>');
    process.exit(1);
  }
  console.log("Salvo.");
} finally {
  await db.close();
}
