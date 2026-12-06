import { abs, type Cents } from "../domain/money.js";
import { addDays, addMonths, diffDays, type ISODate } from "../domain/dates.js";
import type { Account, Tx } from "../domain/types.js";
import { percentile } from "./stats.js";
import type { ScheduledItem } from "./projection.js";

export type Period = "weekly" | "monthly";

export interface Recurrence {
  key: string;
  /** Conta da ocorrência mais recente. */
  accountId: string;
  label: string;
  kind: "expense" | "income";
  period: Period;
  /** Mediana dos valores, com sinal do ledger. */
  expected: Cents;
  lastDate: ISODate;
  nextDate: ISODate;
  occurrences: number;
  /** 0 a 1: fração de ocorrências dentro de ±10% do valor e do intervalo esperado. */
  confidence: number;
  txIds: string[];
}

/** Chave estável do estabelecimento: merchantId ou descrição sem números, datas e pontuação. */
export function merchantKey(t: Pick<Tx, "merchantId" | "description">): string {
  if (t.merchantId) return `m:${t.merchantId}`;
  return (
    "d:" +
    t.description
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/\d+\/\d+/g, " ")
      .replace(/[^a-z ]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

const PERIODS: { period: Period; min: number; max: number }[] = [
  { period: "weekly", min: 6, max: 8 },
  { period: "monthly", min: 26, max: 35 },
];

/**
 * Mesmo estabelecimento, valor dentro de ±10% da mediana e intervalo regular em 3 ou mais
 * ocorrências. Parcelas ficam de fora: são conhecidas pelo emissor, não detectadas.
 * O resultado é sugestão; o usuário confirma antes de virar compromisso.
 */
export function detectRecurrences(txs: Tx[], minOccurrences = 3): Recurrence[] {
  const groups = new Map<string, Tx[]>();
  for (const t of txs) {
    if (t.removedAt || (t.kind !== "expense" && t.kind !== "income")) continue;
    if (t.installmentTotal && t.installmentTotal > 1) continue;
    const k = `${t.kind}|${merchantKey(t)}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(t);
  }

  const out: Recurrence[] = [];
  for (const [k, list] of groups) {
    if (list.length < minOccurrences) continue;
    const sorted = [...list].sort((a, b) => a.date.localeCompare(b.date));
    const intervals = sorted.slice(1).map((t, i) => diffDays(sorted[i]!.date, t.date));
    const medInterval = Number(percentile(intervals.map(BigInt), 0.5));
    const p = PERIODS.find((x) => medInterval >= x.min && medInterval <= x.max);
    if (!p) continue;
    const med = percentile(sorted.map((t) => t.amount), 0.5);
    const tol = abs(med) / 10n;
    const okAmount = sorted.filter((t) => abs(t.amount - med) <= tol).length;
    const okInterval = intervals.filter((d) => d >= p.min && d <= p.max).length;
    const confidence = (okAmount / sorted.length + okInterval / intervals.length) / 2;
    if (confidence < 0.75) continue;
    const last = sorted.at(-1)!;
    out.push({
      key: k,
      accountId: last.accountId,
      label: last.description,
      kind: last.kind as "expense" | "income",
      period: p.period,
      expected: med,
      lastDate: last.date,
      nextDate: p.period === "monthly" ? addMonths(last.date, 1) : addDays(last.date, 7),
      occurrences: sorted.length,
      confidence: Math.round(confidence * 100) / 100,
      txIds: sorted.map((t) => t.id),
    });
  }
  return out.sort((a, b) => a.nextDate.localeCompare(b.nextDate));
}

/**
 * Só recorrências que mexem no caixa entram na projeção: corrente, poupança e cartão (que vira
 * fatura). Rendimento dentro da conta de investimento nunca chega à conta corrente sozinho.
 */
export function cashRecurrences(recs: Recurrence[], accounts: Account[]): Recurrence[] {
  const type = new Map(accounts.map((a) => [a.id, a.type]));
  return recs.filter((r) => {
    const t = type.get(r.accountId);
    return t === "checking" || t === "savings" || t === "credit_card";
  });
}

/** Atraso tolerado antes de considerar que a recorrência parou (fim de semana, banco lento). */
export const RECURRENCE_GRACE_DAYS = { monthly: 10, weekly: 3 } as const;

/**
 * Só as recorrências que continuam acontecendo: a próxima data esperada ainda não passou além da
 * tolerância. Sem isso, um curso cancelado em maio seria projetado como despesa certa para sempre.
 */
export function activeRecurrences(recs: Recurrence[], today: ISODate): Recurrence[] {
  return recs.filter((r) => diffDays(r.nextDate, today) <= RECURRENCE_GRACE_DAYS[r.period]);
}

/**
 * Projeta recorrências em itens agendados entre from e to (inclusive). Receita só é certa se o
 * usuário confirmou; despesa recorrente é sempre tratada como certa, porque errar para menos é pior.
 */
export function expandRecurrences(recs: Recurrence[], from: ISODate, to: ISODate, confirmed: Set<string> = new Set()): ScheduledItem[] {
  const items: ScheduledItem[] = [];
  for (const r of recs) {
    let i = 0;
    for (let d = r.nextDate; d <= to; d = r.period === "monthly" ? addMonths(r.nextDate, ++i) : addDays(r.nextDate, 7 * ++i)) {
      // Despesa que deveria ter ocorrido há até 7 dias e não apareceu ainda vai acontecer: agenda para hoje.
      const overdue = d < from && r.kind === "expense" && diffDays(d, from) <= 7;
      if (d < from && !overdue) continue;
      items.push({
        id: `rec:${r.key}:${d}`,
        date: overdue ? from : d,
        amount: r.expected,
        label: r.label,
        certain: r.kind === "expense" || confirmed.has(r.key),
      });
    }
  }
  return items;
}
