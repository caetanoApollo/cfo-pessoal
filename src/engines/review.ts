/**
 * Revisão da semana: numa tela só, o que pede decisão sua e o resumo dos últimos 7 dias. Nada
 * novo é calculado aqui; junta o que o painel já sabe e ordena pelo que mais importa.
 */
import type { Dashboard } from "../demo/pipeline.js";
import { addDays, type ISODate } from "../domain/dates.js";
import type { Cents } from "../domain/money.js";
import { connectionProblem } from "../data/health.js";
import type { SpendEntry } from "./analysis.js";
import { categoryLabel } from "../ledger/categories.js";
import { budgetStatus, goalPlan, weeklySummary, type WeeklySummary } from "./plans.js";
import type { ScheduledItem } from "./projection.js";

export type ReviewKind = "banco" | "revisar" | "limite" | "receber" | "assinatura" | "meta" | "reserva" | "valor";

export interface ReviewItem {
  kind: ReviewKind;
  key: string;
  title: string;
  detail: string;
  /** Tela onde se resolve. */
  route: "inicio" | "transacoes" | "planejar" | "saude" | "patrimonio";
  /** Valor para mostrar, quando faz sentido. */
  value?: Cents;
}

export interface WeeklyReview {
  week: WeeklySummary;
  /** Gasto variável de uma semana normal: média diária dos últimos 30 dias vezes 7. */
  usualWeek: Cents;
  /** Categorias que mais pesaram na semana. */
  topCategories: { category: string; total: Cents }[];
  /** Livre para decidir hoje. */
  free: Cents;
  items: ReviewItem[];
  upcoming: ScheduledItem[];
}

/** Assinatura que subiu de preço nos últimos 45 dias: tempo de decidir se fica. */
const INCREASE_DAYS = 45;

export function weeklyReview(d: Dashboard, entries: SpendEntry[], now: Date = new Date()): WeeklyReview {
  const today = d.data.today;
  // A semana termina no último dia com dados: com o banco parado, contar até hoje daria gasto zero.
  const asOf = d.data.dataAsOf < today ? d.data.dataAsOf : today;
  const week = weeklySummary(entries, asOf, d.built.input.scheduled);
  const items: ReviewItem[] = [];

  for (const c of d.data.health?.connections ?? []) {
    const p = connectionProblem(c, now);
    if (!p) continue;
    items.push({
      kind: "banco",
      key: `banco:${c.id}`,
      title: p === "consentimento" ? `${c.institution}: renovar a autorização` : p === "parado" ? `${c.institution}: sem dados novos` : `${c.institution}: conexão com erro`,
      detail: "Sem isso, os números desta semana ficam incompletos.",
      route: "saude",
    });
  }

  for (const p of d.pending) items.push({ kind: "revisar", key: `revisar:${p.id}`, title: p.title, detail: p.detail, route: "inicio" });

  if (d.livre.free < 0n)
    items.push({
      kind: "reserva",
      key: "reserva",
      title: "A reserva vai ser usada nos próximos dias",
      detail: "No cenário de decisão, o saldo fica abaixo da reserva mínima. Segure gastos ou antecipe uma entrada.",
      route: "planejar",
      value: -d.livre.free,
    });

  const month = today.slice(0, 7);
  for (const b of budgetStatus(entries, d.data.budgets ?? [], month, today)) {
    if (b.state === "ok") continue;
    items.push({
      kind: "limite",
      key: `limite:${b.category}`,
      title: b.state === "over" ? `Limite estourado: ${categoryLabel(b.category)}` : `Limite acima do ritmo: ${categoryLabel(b.category)}`,
      detail: b.state === "over" ? "O gasto do mês passou do limite." : "No ritmo atual, passa do limite antes do fim do mês.",
      route: "planejar",
      value: b.left < 0n ? -b.left : b.spent,
    });
  }

  for (const r of d.receivables) {
    if (r.paidAt || r.due >= today) continue;
    items.push({
      kind: "receber",
      key: `receber:${r.id}`,
      title: `Não chegou: ${r.name}`,
      detail: `Previsto para ${r.due.slice(8, 10)}/${r.due.slice(5, 7)}${r.payer ? `, de ${r.payer}` : ""}. Cobre ou marque como recebido.`,
      route: "planejar",
      value: r.amount,
    });
  }

  for (const s of d.subscriptions) {
    if (!s.active || !s.increase || s.increase.since < addDays(today, -INCREASE_DAYS)) continue;
    items.push({
      kind: "assinatura",
      key: `assinatura:${s.key}:${s.increase.since}`,
      title: `${s.label} subiu de preço`,
      detail: "Vale manter pelo valor novo?",
      route: "planejar",
      value: s.increase.to - s.increase.from,
    });
  }

  for (const g of d.data.goals ?? []) {
    const p = goalPlan(g, today);
    if (!p.late) continue;
    items.push({ kind: "meta", key: `meta:${g.id}`, title: `Meta atrasada: ${g.name}`, detail: "A data passou. Mude a data ou o valor.", route: "planejar", value: p.remaining });
  }

  for (const m of d.data.manual ?? []) {
    if (!m.stale) continue;
    items.push({
      kind: "valor",
      key: `valor:${m.id}:${m.updatedAt}`,
      title: `Confira o valor de ${m.name}`,
      detail: `Informado em ${m.updatedAt.slice(8, 10)}/${m.updatedAt.slice(5, 7)}/${m.updatedAt.slice(0, 4)}. Atualize para o patrimônio não ficar inflado nem defasado.`,
      route: "patrimonio",
      value: m.current,
    });
  }

  // Categorias da semana: as mesmas entradas, só os 7 dias.
  const byCat = new Map<string, Cents>();
  for (const e of entries) if (e.date >= week.from && e.date <= week.to) byCat.set(e.category, (byCat.get(e.category) ?? 0n) + e.value);
  const topCategories = [...byCat.entries()]
    .filter(([, v]) => v > 0n)
    .map(([category, total]) => ({ category, total }))
    .sort((a, b) => (b.total > a.total ? 1 : -1))
    .slice(0, 3);

  return {
    week,
    usualWeek: d.daily.usualPerDay * 7n,
    topCategories,
    free: d.livre.free,
    items,
    // O que vence conta a partir de hoje, mesmo com o banco parado.
    upcoming: d.built.input.scheduled.filter((x) => x.amount < 0n && x.date >= today && x.date <= addDays(today, 7)).sort((a, b) => a.date.localeCompare(b.date)),
  };
}

/** Segunda-feira da semana de uma data (chave da revisão feita). */
export function weekKey(d: ISODate): ISODate {
  const day = new Date(`${d}T12:00:00Z`).getUTCDay();
  return addDays(d, -((day + 6) % 7));
}
