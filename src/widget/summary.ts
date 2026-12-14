/**
 * Resumo para o widget do iPhone. O widget só lê endereços públicos e sem chave, então este arquivo
 * vai sem criptografia para o branch público cfo-resumo, sobrescrito a cada sync.
 *
 * Só números de controle de gasto: o que pode gastar hoje, o gasto do mês e dos últimos 7 dias,
 * limites, a próxima conta e as categorias do mês. Nada de saldo de conta, investimento, patrimônio,
 * renda, nome de loja ou de pessoa. Quem mudar isto aqui precisa manter essa regra.
 */
import type { Dashboard } from "../demo/pipeline.js";
import type { ISODate } from "../domain/dates.js";
import type { Cents } from "../domain/money.js";
import { previousMonth } from "../engines/analysis.js";
import { entriesOf } from "../engines/monthClose.js";
import { budgetStatus } from "../engines/plans.js";
import { weeklyReview } from "../engines/review.js";
import { categoryLabel } from "../ledger/categories.js";

/** Contas a partir deste valor entram como "próxima conta" (as pequenas não mudam decisão). */
const NEXT_MIN = 5000n;

export interface WidgetSummary {
  v: 1;
  /** Última leitura dos bancos (ISO) e hora em que este resumo foi feito. */
  dados: string | null;
  feito: string;
  hoje: { data: ISODate; pode: number; porDia: number; gasto: number; ate: ISODate };
  mes: { mes: string; gasto: number; mesPassadoAteHoje: number | null };
  /** Soma dos limites do mês; null sem limites definidos. */
  limites: { total: number; gasto: number; resta: number } | null;
  proxima: { nome: string; valor: number; data: ISODate } | null;
  /** Gasto variável de cada um dos últimos 7 dias com dados, do mais antigo ao mais recente. */
  dias: { data: ISODate; valor: number }[];
  categorias: { nome: string; valor: number }[];
  /** Quantas coisas pedem decisão na revisão da semana. */
  revisar: number;
}

const reais = (c: Cents) => Number(c) / 100;

/**
 * Rótulo da conta pelo tipo, nunca pelo texto do extrato, que pode ter nome de pessoa ou de loja.
 */
function safeLabel(id: string): string {
  if (id.startsWith("bill:") || id.startsWith("cycle:")) return "Fatura do cartão";
  if (id.startsWith("goal:")) return "Guardar para meta";
  if (id.startsWith("rec:")) return "Conta do mês";
  if (id.startsWith("inst:")) return "Parcela";
  return "Conta agendada";
}

export function widgetSummary(d: Dashboard, now: Date = new Date()): WidgetSummary {
  const today = d.data.today;
  const month = today.slice(0, 7);
  const entries = entriesOf(d);
  const day = Number(today.slice(8, 10));
  const prev = previousMonth(month);
  const prevEntries = entries.filter((e) => e.date.startsWith(prev));
  const hasPrev = prevEntries.length > 0 || d.months.some((m) => m.month === prev);
  const prevToDay = prevEntries.filter((e) => Number(e.date.slice(8, 10)) <= day).reduce((s, e) => s + e.value, 0n);
  const cur = d.months.find((m) => m.month === month);

  const budgets = budgetStatus(entries, d.data.budgets ?? [], month, today);
  const limites = budgets.length
    ? (() => {
        const total = budgets.reduce((s, b) => s + b.available, 0n);
        const gasto = budgets.reduce((s, b) => s + b.spent, 0n);
        return { total: reais(total), gasto: reais(gasto), resta: reais(total - gasto) };
      })()
    : null;

  const next = d.built.input.scheduled
    .filter((s) => s.amount <= -NEXT_MIN && s.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date))[0];

  const byCat = new Map<string, Cents>();
  for (const e of entries) if (e.date.startsWith(month)) byCat.set(e.category, (byCat.get(e.category) ?? 0n) + e.value);

  return {
    v: 1,
    dados: d.data.lastSyncAt,
    feito: now.toISOString(),
    hoje: { data: today, pode: reais(d.daily.leftToday), porDia: reais(d.daily.perDay), gasto: reais(d.daily.spentToday), ate: d.daily.bindingDate },
    mes: { mes: month, gasto: reais(cur?.spent ?? 0n), mesPassadoAteHoje: hasPrev ? reais(prevToDay) : null },
    limites,
    proxima: next ? { nome: safeLabel(next.id), valor: reais(-next.amount), data: next.date } : null,
    dias: d.daily.lastDays.map((x) => ({ data: x.date, valor: reais(x.spent) })),
    categorias: [...byCat.entries()]
      .filter(([, v]) => v > 0n)
      .sort((a, b) => (b[1] > a[1] ? 1 : -1))
      .slice(0, 4)
      .map(([k, v]) => ({ nome: categoryLabel(k), valor: reais(v) })),
    revisar: weeklyReview(d, entries, now).items.length,
  };
}
