/**
 * Proventos: dividendos, JCP, rendimento de FII e cupons, lidos dos movimentos de cada aplicação na
 * Pluggy (GET /investments/{id}/transactions, tipo INTEREST). Guardados por id do movimento, então
 * ler de novo não duplica. Renda passiva por mês e yield on cost saem daqui.
 * Sem node:* aqui: roda também no navegador (modo GitHub Pages).
 */
import type { Db } from "../db/core.js";
import * as repo from "../db/repo.js";
import { addDays, type ISODate } from "../domain/dates.js";
import { centsFromNumber, type Cents } from "../domain/money.js";
import type { Investment } from "../engines/investments.js";
import { pluggyDate, type PluggyInvestmentTransaction } from "../ingest/pluggy.js";

export const SETTING_INVESTMENT_INCOME = "investment_income";
/** Último dia em que os movimentos de cada item foram lidos: uma leitura por dia basta. */
export const SETTING_INCOME_CHECKED = "investment_income_checked";

export interface IncomeEvent {
  id: string;
  date: ISODate;
  amount: Cents;
  investmentId: string;
  name: string;
  code: string | null;
  institution: string;
}

interface StoredEvent extends Omit<IncomeEvent, "amount"> {
  amount: string;
}

/** Proventos de uma aplicação a partir dos movimentos dela. */
export function incomeEventsFrom(inv: Investment, txs: PluggyInvestmentTransaction[]): IncomeEvent[] {
  return txs
    .filter((t) => t.type === "INTEREST" && t.movementType !== "DEBIT" && Math.abs(t.amount) > 0)
    .map((t) => ({
      id: t.id,
      date: pluggyDate(t.date),
      amount: centsFromNumber(Math.abs(t.amount)),
      investmentId: inv.id,
      name: inv.name,
      code: inv.code,
      institution: inv.institution,
    }));
}

export async function loadIncome(db: Db): Promise<IncomeEvent[]> {
  const all = (await repo.getSetting<Record<string, StoredEvent>>(db, SETTING_INVESTMENT_INCOME)) ?? {};
  return Object.values(all)
    .map((e) => ({ ...e, amount: BigInt(e.amount) }))
    .sort((a, b) => b.date.localeCompare(a.date));
}

export async function saveIncome(db: Db, events: IncomeEvent[]) {
  if (!events.length) return;
  const all = { ...((await repo.getSetting<Record<string, StoredEvent>>(db, SETTING_INVESTMENT_INCOME)) ?? {}) };
  for (const e of events) all[e.id] = { ...e, amount: e.amount.toString() };
  await repo.setSetting(db, SETTING_INVESTMENT_INCOME, all);
}

export interface PassiveIncome {
  /** Últimos 12 meses, do mais antigo ao atual. */
  months: { month: string; total: Cents }[];
  last12: Cents;
  /** Média dos 12 meses (inclui meses sem provento). */
  perMonth: Cents;
  /** Proventos de 12 meses sobre o valor aplicado nas aplicações que pagaram; null sem o aplicado de todas. */
  yieldOnCost: number | null;
  /** Quem mais pagou em 12 meses. */
  byAsset: { name: string; code: string | null; total: Cents }[];
  recent: IncomeEvent[];
}

export function passiveIncome(events: IncomeEvent[], investments: Investment[], today: ISODate): PassiveIncome {
  const month0 = today.slice(0, 7);
  const months: { month: string; total: Cents }[] = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(`${month0}-15T12:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - i);
    months.push({ month: d.toISOString().slice(0, 7), total: 0n });
  }
  const first = months[0]!.month;
  const inWindow = events.filter((e) => e.date.slice(0, 7) >= first && e.date <= today);
  for (const e of inWindow) months.find((m) => m.month === e.date.slice(0, 7))!.total += e.amount;
  const last12 = inWindow.reduce((s, e) => s + e.amount, 0n);
  const by = new Map<string, { name: string; code: string | null; total: Cents }>();
  for (const e of inWindow) {
    const k = e.code ?? e.name;
    const x = by.get(k) ?? { name: e.name, code: e.code, total: 0n };
    x.total += e.amount;
    by.set(k, x);
  }
  const payers = new Set(inWindow.map((e) => e.investmentId));
  const paying = investments.filter((i) => payers.has(i.id));
  const allCost = paying.length > 0 && paying.length === payers.size && paying.every((i) => i.invested !== null && i.invested > 0n);
  const cost = allCost ? paying.reduce((s, i) => s + i.invested!, 0n) : 0n;
  return {
    months,
    last12,
    perMonth: last12 / 12n,
    yieldOnCost: cost > 0n ? Number((last12 * 10000n) / cost) / 10000 : null,
    byAsset: [...by.values()].sort((a, b) => (b.total > a.total ? 1 : -1)).slice(0, 8),
    recent: events.filter((e) => e.date >= addDays(today, -60) && e.date <= today).slice(0, 10),
  };
}
