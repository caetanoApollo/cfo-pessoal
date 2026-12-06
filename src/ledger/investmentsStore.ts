/**
 * Gravação das aplicações lidas a cada sync. A lista atual de cada item fica em app_setting (todos
 * os campos), e o valor de cada aplicação no dia vai para position_snapshot, que guarda a evolução.
 */
import type { Db } from "../db/db.js";
import * as repo from "../db/repo.js";
import type { ISODate } from "../domain/dates.js";
import type { Investment } from "../engines/investments.js";

export const SETTING_INVESTMENTS = "investments";

const CENTS: (keyof Investment)[] = ["balance", "gross", "invested", "profit", "withdrawable", "taxes"];
type Stored = Record<string, unknown>;

const toStored = (i: Investment): Stored => Object.fromEntries(Object.entries(i).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v]));
const fromStored = (s: Stored): Investment =>
  Object.fromEntries(Object.entries(s).map(([k, v]) => [k, CENTS.includes(k as keyof Investment) && v !== null && v !== undefined ? BigInt(v as string) : v])) as unknown as Investment;

/** Substitui a lista do item pela lida agora e registra o valor do dia de cada aplicação. */
export async function saveItemInvestments(db: Db, itemId: string, list: Investment[], day: ISODate) {
  const all = (await repo.getSetting<Record<string, Stored[]>>(db, SETTING_INVESTMENTS)) ?? {};
  all[itemId] = list.map(toStored);
  await repo.setSetting(db, SETTING_INVESTMENTS, all);
  for (const i of list) {
    await db.query(
      `INSERT INTO asset (id, class, name, issuer, index_name, maturity) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO UPDATE SET class = EXCLUDED.class, name = EXCLUDED.name, issuer = EXCLUDED.issuer,
         index_name = EXCLUDED.index_name, maturity = EXCLUDED.maturity`,
      [i.id, [i.type, i.subtype].filter(Boolean).join("/"), i.name, i.issuer, i.rateType, i.dueDate],
    );
    await db.query(
      `INSERT INTO position_snapshot (asset_id, day, quantity, market_value_cents, source) VALUES ($1,$2,$3,$4,'pluggy')
       ON CONFLICT (asset_id, day) DO UPDATE SET quantity = EXCLUDED.quantity, market_value_cents = EXCLUDED.market_value_cents`,
      [i.id, day, i.quantity, i.balance.toString()],
    );
  }
}

export async function loadInvestments(db: Db): Promise<Investment[]> {
  const all = (await repo.getSetting<Record<string, Stored[]>>(db, SETTING_INVESTMENTS)) ?? {};
  const costs = (await repo.getSetting<Record<string, string>>(db, SETTING_INVESTMENT_COST)) ?? {};
  return Object.values(all)
    .flat()
    .map(fromStored)
    .map((i) => {
      const c = costs[costKey(i)];
      // Valor informado por você manda; o lucro passa a ser o valor de hoje menos ele.
      return c === undefined ? i : { ...i, invested: BigInt(c), profit: null, investedManual: true };
    });
}

/** Quanto você aplicou em cada aplicação, quando o banco não informa. */
export const SETTING_INVESTMENT_COST = "investment_cost";

/**
 * Chave estável da aplicação: o id da Pluggy muda quando o banco é reconectado, a instituição e o
 * código (ou o nome) não.
 */
export const costKey = (i: Pick<Investment, "institution" | "code" | "isin" | "name">) => `${i.institution}|${i.isin ?? i.code ?? i.name}`;

export async function setInvestmentCost(db: Db, key: string, amount: bigint | null) {
  const costs = { ...((await repo.getSetting<Record<string, string>>(db, SETTING_INVESTMENT_COST)) ?? {}) };
  if (amount === null) delete costs[key];
  else costs[key] = amount.toString();
  await repo.setSetting(db, SETTING_INVESTMENT_COST, costs);
  return { key, amount: amount?.toString() ?? null };
}

/** Total da carteira em cada dia em que houve leitura. */
export async function loadInvestmentHistory(db: Db): Promise<{ date: ISODate; total: bigint }[]> {
  const { rows } = await db.query<{ day: Date | string; total: string }>(
    `SELECT day, SUM(market_value_cents)::text AS total FROM position_snapshot GROUP BY day ORDER BY day`,
  );
  return rows.map((r) => ({ date: (typeof r.day === "string" ? r.day : r.day.toISOString()).slice(0, 10), total: BigInt(r.total) }));
}
