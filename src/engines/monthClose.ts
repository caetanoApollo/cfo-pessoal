/**
 * Fechamento do mês: o resumo de um mês encerrado, para a página Fechamento e o aviso do dia 1.
 * Tudo sai do que o painel já calcula; nada é estimado.
 */
import type { Dashboard } from "../demo/pipeline.js";
import type { ISODate } from "../domain/dates.js";
import type { Cents } from "../domain/money.js";
import { displayName } from "../ledger/names.js";
import { categoriesForMonth, previousMonth, spendEntries, type CategoryRow, type SpendEntry } from "./analysis.js";
import { budgetStatus, type BudgetStatus } from "./plans.js";

export interface MonthClose {
  month: string;
  income: Cents;
  spent: Cents;
  net: Cents;
  savingsRate: number | null;
  /** Gasto do mês anterior e média dos 3 anteriores; null quando não há esses meses nos dados. */
  prevSpent: Cents | null;
  avg3Spent: Cents | null;
  /** Patrimônio no último dia do mês anterior e no último dia deste. */
  worthStart: Cents | null;
  worthEnd: Cents | null;
  /** Categorias que mais subiram e mais caíram contra a média dos 3 meses anteriores. */
  up: CategoryRow[];
  down: CategoryRow[];
  /** Maiores gastos do mês. */
  biggest: { who: string; value: Cents; date: ISODate; category: string }[];
  budgets: BudgetStatus[];
}

/** Último mês completo antes de hoje. */
export const lastClosedMonth = (today: ISODate) => previousMonth(today.slice(0, 7));

export function entriesOf(d: Dashboard): SpendEntry[] {
  const names = d.data.names ?? {};
  const cnpj = d.data.cnpjNames ?? {};
  return spendEntries(d.txs, (t) => displayName(t, names, cnpj), { splits: d.data.splits, tagsOf: (t) => (d.data.tags ?? {})[t.id] ?? [] });
}

/** Meses fechados que existem nos dados, do mais recente para o mais antigo. */
export function closedMonths(d: Dashboard): string[] {
  const current = d.data.today.slice(0, 7);
  return d.months
    .map((m) => m.month)
    .filter((m) => m < current)
    .reverse();
}

export function monthClose(d: Dashboard, month: string, entries: SpendEntry[] = entriesOf(d)): MonthClose | null {
  const i = d.months.findIndex((m) => m.month === month);
  if (i < 0) return null;
  const m = d.months[i]!;
  const before = d.months.slice(Math.max(0, i - 3), i);
  const worthAt = (prefix: string) => {
    const days = d.worthSeries.filter((p) => p.date.startsWith(prefix));
    return days.length ? days.at(-1)!.net : null;
  };
  const cats = categoriesForMonth(entries, month);
  const biggest = entries
    .filter((e) => e.date.startsWith(month) && e.value > 0n)
    .sort((a, b) => (b.value > a.value ? 1 : -1))
    .slice(0, 5)
    .map((e) => ({ who: e.who, value: e.value, date: e.date, category: e.category }));
  const lastDay = `${month}-31` as ISODate;
  return {
    month,
    income: m.income,
    spent: m.spent,
    net: m.net,
    savingsRate: m.savingsRate,
    prevSpent: before.length ? before.at(-1)!.spent : null,
    avg3Spent: before.length === 3 ? before.reduce((s, x) => s + x.spent, 0n) / 3n : null,
    worthStart: worthAt(previousMonth(month)),
    worthEnd: worthAt(month),
    up: cats.filter((c) => c.delta > 0n).sort((a, b) => (b.delta > a.delta ? 1 : -1)).slice(0, 3),
    down: cats.filter((c) => c.delta < 0n).sort((a, b) => (a.delta > b.delta ? 1 : -1)).slice(0, 3),
    biggest,
    budgets: budgetStatus(entries, d.data.budgets ?? [], month, lastDay),
  };
}
