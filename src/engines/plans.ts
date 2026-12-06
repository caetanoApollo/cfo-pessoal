/**
 * Planos do usuário sobre os números: limites por categoria, metas com data, painel de assinaturas,
 * linha do tempo das faturas e resumo da semana. Tudo determinístico, em centavos, sem rede.
 */
import { abs, type Cents } from "../domain/money.js";
import { addDays, addMonths, diffDays, monthOf, type ISODate } from "../domain/dates.js";
import type { CardBill, Tx } from "../domain/types.js";
import type { SpendEntry } from "./analysis.js";
import { monthRange, previousMonth } from "./analysis.js";
import type { ScheduledItem } from "./projection.js";
import { RECURRENCE_GRACE_DAYS, type Recurrence } from "./recurrence.js";

const sumOf = (xs: Cents[]) => xs.reduce((s, v) => s + v, 0n);
const lastDay = (m: string) => {
  const [y, mm] = m.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, mm, 0)).getUTCDate();
};

/* ---------------- Limites por categoria ---------------- */

export interface Budget {
  category: string;
  /** Limite do mês, positivo. */
  limit: Cents;
  /** Sobra (ou estouro) passa para o mês seguinte. */
  rollover: boolean;
  /** Primeiro mês do limite ("AAAA-MM"): a sobra só conta daí em diante. */
  since: string;
}

export interface BudgetStatus {
  category: string;
  limit: Cents;
  /** Sobra acumulada dos meses anteriores; negativa quando o estouro passou adiante. */
  carried: Cents;
  /** Limite do mês mais a sobra. */
  available: Cents;
  spent: Cents;
  /** available - spent; negativo é estouro. */
  left: Cents;
  /** Quanto seria o esperado até hoje, gastando por igual no mês. */
  expectedByNow: Cents;
  state: "ok" | "attention" | "over";
}

const spentIn = (entries: SpendEntry[], category: string, month: string, until?: ISODate) =>
  sumOf(entries.filter((e) => e.category === category && monthOf(e.date) === month && (!until || e.date <= until)).map((e) => e.value));

/**
 * Situação de cada limite no mês. A sobra é cumulativa: sobrou 100 em outubro e estourou 30 em
 * novembro, dezembro começa com +70. "Atenção" quando o gasto passou do ritmo do mês em mais de 10%.
 */
export function budgetStatus(entries: SpendEntry[], budgets: Budget[], month: string, asOf: ISODate): BudgetStatus[] {
  return budgets.map((b) => {
    let carried = 0n;
    if (b.rollover && b.since < month) for (const m of monthRange(b.since, previousMonth(month))) carried += b.limit - spentIn(entries, b.category, m);
    const available = b.limit + carried;
    const partial = monthOf(asOf) === month;
    const spent = spentIn(entries, b.category, month, partial ? asOf : undefined);
    const days = lastDay(month);
    const day = partial ? Number(asOf.slice(8, 10)) : days;
    const expectedByNow = available > 0n ? (available * BigInt(day)) / BigInt(days) : 0n;
    const left = available - spent;
    const state = left < 0n ? "over" : partial && spent > expectedByNow + expectedByNow / 10n ? "attention" : "ok";
    return { category: b.category, limit: b.limit, carried, available, spent, left, expectedByNow, state };
  });
}

/* ---------------- Metas com data ---------------- */

export interface Goal {
  id: string;
  name: string;
  target: Cents;
  /** Quanto já está guardado para ela. */
  saved: Cents;
  /** Data em que quer ter o valor. */
  due: ISODate;
}

export interface GoalPlan extends Goal {
  remaining: Cents;
  /** Meses de contribuição até a data, contando o atual; no mínimo 1. */
  monthsLeft: number;
  /** Quanto guardar por mês para chegar na data. */
  monthly: Cents;
  /** 0 a 1. */
  progress: number;
  done: boolean;
  /** A data já passou e falta dinheiro. */
  late: boolean;
}

export function goalPlan(g: Goal, today: ISODate): GoalPlan {
  const remaining = g.target > g.saved ? g.target - g.saved : 0n;
  const months = (Number(g.due.slice(0, 4)) - Number(today.slice(0, 4))) * 12 + Number(g.due.slice(5, 7)) - Number(today.slice(5, 7));
  const monthsLeft = Math.max(1, months);
  const monthly = remaining === 0n ? 0n : (remaining + BigInt(monthsLeft) - 1n) / BigInt(monthsLeft);
  return {
    ...g,
    remaining,
    monthsLeft,
    monthly,
    progress: g.target > 0n ? Math.min(1, Number(g.saved) / Number(g.target)) : 0,
    done: remaining === 0n,
    late: remaining > 0n && g.due < today,
  };
}

/**
 * Contribuições das metas como saídas agendadas no dia 1 de cada mês, até a data de cada meta. Assim
 * o Livre e a projeção já descontam o que você combinou de guardar.
 */
export function goalScheduled(goals: Goal[], today: ISODate, to: ISODate): ScheduledItem[] {
  const out: ScheduledItem[] = [];
  for (const g of goals) {
    const p = goalPlan(g, today);
    if (p.done || p.late) continue;
    for (let d = `${addMonths(today, 1).slice(0, 7)}-01` as ISODate; d <= to && d <= g.due; d = addMonths(d, 1))
      out.push({ id: `goal:${g.id}:${d}`, date: d, amount: -p.monthly, label: `Guardar para ${g.name}`, certain: true });
  }
  return out;
}

/* ---------------- Assinaturas e cobranças recorrentes ---------------- */

export interface Subscription {
  key: string;
  label: string;
  period: Recurrence["period"];
  /** Último valor cobrado, positivo. */
  amount: Cents;
  monthly: Cents;
  yearly: Cents;
  lastDate: ISODate;
  nextDate: ISODate;
  active: boolean;
  /** Aumento de preço: valor anterior e data da primeira cobrança no valor novo. */
  increase: { from: Cents; to: Cents; since: ISODate } | null;
  accountId: string;
}

/**
 * Cada despesa recorrente detectada, ativa ou parada. Aumento: o último valor ficou mais de 3% acima
 * da mediana das cobranças anteriores.
 */
export function subscriptions(recs: Recurrence[], txs: Tx[], today: ISODate): Subscription[] {
  const byId = new Map(txs.map((t) => [t.id, t]));
  return recs
    .filter((r) => r.kind === "expense")
    .map((r) => {
      const list = r.txIds
        .map((id) => byId.get(id))
        .filter((t): t is Tx => !!t)
        .sort((a, b) => a.date.localeCompare(b.date));
      const last = list.at(-1);
      const amount = abs(last?.amount ?? r.expected);
      let increase: Subscription["increase"] = null;
      if (list.length >= 2) {
        const prev = list
          .slice(0, -1)
          .map((t) => abs(t.amount))
          .sort((a, b) => (a < b ? -1 : 1));
        const med = prev[Math.floor(prev.length / 2)]!;
        if (amount * 100n > med * 103n) {
          let i = list.length - 1;
          while (i > 0 && abs(list[i - 1]!.amount) * 100n > med * 103n) i--;
          increase = { from: med, to: amount, since: list[i]!.date };
        }
      }
      const monthly = r.period === "weekly" ? (amount * 52n) / 12n : amount;
      return {
        key: r.key,
        label: r.label,
        period: r.period,
        amount,
        monthly,
        yearly: monthly * 12n,
        lastDate: r.lastDate,
        nextDate: r.nextDate,
        active: diffDays(r.nextDate, today) <= RECURRENCE_GRACE_DAYS[r.period],
        increase,
        accountId: r.accountId,
      };
    })
    .sort((a, b) => Number(b.active) - Number(a.active) || (b.monthly > a.monthly ? 1 : b.monthly < a.monthly ? -1 : 0));
}

/* ---------------- Faturas: linha do tempo e alerta ---------------- */

export interface BillMonth {
  dueDate: ISODate;
  /** Fatura fechada (valor do banco) ou a próxima, ainda aberta (compras até hoje). */
  current: Cents;
  /** Parcelas de compras já feitas que caem nessa fatura. */
  installments: Cents;
  total: Cents;
  source: "closed" | "open" | "installments";
}

export interface BillTimeline {
  accountId: string;
  months: BillMonth[];
  /** Média das últimas faturas fechadas (até 6). */
  average: Cents | null;
  /** A próxima fatura passa da média em mais de 20%. */
  alert: { dueDate: ISODate; total: Cents; overBy: Cents } | null;
}

export function billTimeline(
  accountId: string,
  bills: CardBill[],
  cycle: { nextDueDate: ISODate; unbilled?: Cents } | undefined,
  installments: ScheduledItem[],
  today: ISODate,
  monthsAhead = 6,
): BillTimeline {
  const mine = bills.filter((b) => b.accountId === accountId).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const past = mine.filter((b) => b.dueDate < today && b.total > 0n).slice(-6);
  const average = past.length ? sumOf(past.map((b) => b.total)) / BigInt(past.length) : null;
  const inst = installments.filter((i) => i.accountId === accountId);
  const months: BillMonth[] = [];
  const unpaid = mine.filter((b) => b.dueDate >= today && !b.paidAt);
  for (const b of unpaid) months.push({ dueDate: b.dueDate, current: b.outstanding ?? b.total, installments: 0n, total: b.outstanding ?? b.total, source: "closed" });
  if (cycle) {
    for (let i = 0; i < monthsAhead; i++) {
      const due = addMonths(cycle.nextDueDate, i);
      if (months.some((m) => m.dueDate.slice(0, 7) === due.slice(0, 7))) continue;
      const instTotal = abs(sumOf(inst.filter((x) => x.date.slice(0, 7) === due.slice(0, 7)).map((x) => x.amount)));
      const current = i === 0 ? (cycle.unbilled ?? 0n) : 0n;
      months.push({ dueDate: due, current, installments: instTotal, total: current + instTotal, source: i === 0 ? "open" : "installments" });
    }
  }
  months.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const next = months[0];
  const alert = next && average && next.total * 100n > average * 120n ? { dueDate: next.dueDate, total: next.total, overBy: next.total - average } : null;
  return { accountId, months, average, alert };
}

/* ---------------- Resumo da semana ---------------- */

export interface WeeklySummary {
  from: ISODate;
  to: ISODate;
  total: Cents;
  previous: Cents;
  count: number;
  top: { category: string; total: Cents } | null;
  biggest: { who: string; value: Cents; date: ISODate } | null;
  upcoming: ScheduledItem[];
  upcomingTotal: Cents;
}

/** Últimos 7 dias até asOf, contra os 7 anteriores, e o que vence nos próximos 7. */
export function weeklySummary(entries: SpendEntry[], asOf: ISODate, scheduled: ScheduledItem[]): WeeklySummary {
  const from = addDays(asOf, -6);
  const prevFrom = addDays(asOf, -13);
  const week = entries.filter((e) => e.date >= from && e.date <= asOf);
  const prev = entries.filter((e) => e.date >= prevFrom && e.date < from);
  const byCat = new Map<string, Cents>();
  for (const e of week) byCat.set(e.category, (byCat.get(e.category) ?? 0n) + e.value);
  const topEntry = [...byCat].sort((a, b) => (b[1] > a[1] ? 1 : -1))[0];
  const biggest = [...week].sort((a, b) => (b.value > a.value ? 1 : -1))[0];
  const until = addDays(asOf, 7);
  const upcoming = scheduled.filter((s) => s.date > asOf && s.date <= until && s.amount < 0n).sort((a, b) => a.date.localeCompare(b.date));
  return {
    from,
    to: asOf,
    total: sumOf(week.map((e) => e.value)),
    previous: sumOf(prev.map((e) => e.value)),
    count: new Set(week.filter((e) => e.value > 0n).map((e) => e.txId)).size,
    top: topEntry && topEntry[1] > 0n ? { category: topEntry[0], total: topEntry[1] } : null,
    biggest: biggest && biggest.value > 0n ? { who: biggest.who, value: biggest.value, date: biggest.date } : null,
    upcoming,
    upcomingTotal: abs(sumOf(upcoming.map((s) => s.amount))),
  };
}
