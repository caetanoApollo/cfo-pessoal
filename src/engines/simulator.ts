import { addDays, addMonths } from "../domain/dates.js";
import type { ISODate } from "../domain/dates.js";
import { formatBRL, type Cents } from "../domain/money.js";
import { livreParaDecidir, type ProjectionInput, type Projection, type ScheduledItem } from "./projection.js";

export type Hypothetical =
  | { kind: "one_off"; label: string; date: ISODate; amount: Cents }
  | { kind: "installments"; label: string; firstDate: ISODate; installmentAmount: Cents; count: number }
  | { kind: "recurring_monthly"; label: string; firstDate: ISODate; amount: Cents; months: number };

/** `amount` e parcelas são custos positivos; viram saídas certas na projeção. */
export function toScheduled(h: Hypothetical, idPrefix = "sim"): ScheduledItem[] {
  if (h.kind === "one_off") {
    assertPositive(h.amount);
    return [{ id: `${idPrefix}:${h.label}`, date: h.date, amount: -h.amount, label: h.label, certain: true }];
  }
  if (h.kind === "installments") {
    assertPositive(h.installmentAmount);
    return Array.from({ length: h.count }, (_, i) => ({
      id: `${idPrefix}:${h.label}:${i + 1}`,
      date: addMonths(h.firstDate, i),
      amount: -h.installmentAmount,
      label: `${h.label} ${i + 1}/${h.count}`,
      certain: true,
    }));
  }
  assertPositive(h.amount);
  return Array.from({ length: h.months }, (_, i) => ({
    id: `${idPrefix}:${h.label}:${i + 1}`,
    date: addMonths(h.firstDate, i),
    amount: -h.amount,
    label: h.label,
    certain: true,
  }));
}

function assertPositive(v: Cents) {
  if (v <= 0n) throw new Error("Custos hipotéticos devem ser positivos");
}

export interface SimulationVerdict {
  before: Projection;
  after: Projection;
  freeBefore: Cents;
  freeAfter: Cents;
  lowestAfter: { date: ISODate; balance: Cents };
  reserveViolated: boolean;
  /** Quanto da reserva é invadido (positivo) no pior ponto. 0 se não viola. */
  shortfall: Cents;
  recommendation: "ok" | "aguardar";
  /** Menor adiamento em dias, da compra à vista única, que evita violar a reserva dentro do horizonte. null se não aplicável ou se nenhum adiamento dentro do horizonte resolve. */
  earliestSafeDelayDays: number | null;
  /** Custo total em dias de renda líquida, se a renda mensal foi informada. */
  incomeDays: number | null;
  reasons: string[];
}

export interface SimulationOptions {
  /** Renda líquida mensal, para converter o custo em dias de trabalho. */
  monthlyNetIncome?: Cents;
}

/**
 * Insere itens hipotéticos na projeção e compara com a linha de base.
 * A recomendação de aguardar só aparece quando uma regra objetiva é violada: a reserva mínima.
 */
export function simulate(base: ProjectionInput, items: Hypothetical[], opts: SimulationOptions = {}): SimulationVerdict {
  const horizon = Math.max(base.horizonDays, 90);
  const baseInput: ProjectionInput = { ...base, horizonDays: horizon };
  const before = livreParaDecidir(baseInput);
  const extra = items.flatMap((h, i) => toScheduled(h, `sim${i}`));
  const after = livreParaDecidir({ ...baseInput, scheduled: [...base.scheduled, ...extra] });

  const reserveViolated = after.free < 0n;
  const shortfall = reserveViolated ? -after.free : 0n;
  const reasons: string[] = [];
  reasons.push(`Livre antes ${formatBRL(before.free)}, depois ${formatBRL(after.free)}.`);
  reasons.push(`Menor saldo projetado em ${horizon} dias: ${formatBRL(after.lowest.balance)} em ${after.lowest.date}.`);
  if (reserveViolated) reasons.push(`A reserva mínima de ${formatBRL(base.reserve)} é violada em ${formatBRL(shortfall)}.`);

  let earliestSafeDelayDays: number | null = null;
  const single = items.length === 1 ? items[0]! : null;
  if (reserveViolated && single && single.kind === "one_off") {
    const end = addDays(base.today, horizon);
    for (let d = 1; addDays(single.date, d) <= end; d++) {
      const delayed = livreParaDecidir({
        ...baseInput,
        scheduled: [...base.scheduled, ...toScheduled({ ...single, date: addDays(single.date, d) }, "delay")],
      });
      if (delayed.free >= 0n) {
        earliestSafeDelayDays = d;
        reasons.push(`Adiar a compra em ${d} dia(s) evita violar a reserva.`);
        break;
      }
    }
  }

  let incomeDays: number | null = null;
  if (opts.monthlyNetIncome && opts.monthlyNetIncome > 0n) {
    const total = extra.reduce((s, e) => s - e.amount, 0n);
    incomeDays = Number((total * 300n) / opts.monthlyNetIncome) / 10; // 30 dias por mês, 1 casa
    reasons.push(`O custo total equivale a ${incomeDays.toFixed(1)} dias de renda líquida.`);
  }

  return {
    before,
    after,
    freeBefore: before.free,
    freeAfter: after.free,
    lowestAfter: after.lowest,
    reserveViolated,
    shortfall,
    recommendation: reserveViolated ? "aguardar" : "ok",
    earliestSafeDelayDays,
    incomeDays,
    reasons,
  };
}

/** À vista contra parcelado (com ou sem juros: informe o valor da parcela efetiva). */
export function compareCashVsInstallments(
  base: ProjectionInput,
  label: string,
  date: ISODate,
  cashPrice: Cents,
  installmentAmount: Cents,
  count: number,
  opts: SimulationOptions = {},
): { cash: SimulationVerdict; installments: SimulationVerdict; extraCostOfInstallments: Cents } {
  return {
    cash: simulate(base, [{ kind: "one_off", label, date, amount: cashPrice }], opts),
    installments: simulate(base, [{ kind: "installments", label, firstDate: date, installmentAmount, count }], opts),
    extraCostOfInstallments: installmentAmount * BigInt(count) - cashPrice,
  };
}
