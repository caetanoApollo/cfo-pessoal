import { addDays, type ISODate } from "../domain/dates.js";
import type { Cents } from "../domain/money.js";
import { mean } from "./stats.js";
import type { ProjectionInput } from "./projection.js";

/**
 * Quanto dá para gastar por dia.
 *
 * A pergunta: qual o maior valor fixo por dia que, gasto todos os dias a partir de hoje, nunca deixa
 * o saldo abaixo da reserva no horizonte, contando só as entradas certas e todas as saídas agendadas
 * (faturas, ciclo aberto do cartão, contas, parcelas)? Para cada dia i do horizonte, o saldo agendado
 * até ali menos a reserva tem que cobrir i+1 dias de gasto; o limite é o menor desses quocientes.
 *
 * Não depende de achar "o próximo salário": se ele cai daqui a 12 dias, os 12 primeiros dias é que
 * apertam e o resultado é o saldo dividido até lá. O dia que define o limite vai junto, para a tela
 * dizer por quê.
 *
 * O gasto variável que já saiu hoje está no saldo. Ele é devolvido ao cálculo para dar o valor do dia
 * inteiro, e o restante de hoje é esse valor menos o que já foi gasto.
 */
export interface DailyAllowance {
  /** Valor por dia, dia inteiro de hoje incluído. Negativo quando a reserva já está comprometida. */
  perDay: Cents;
  /** perDay menos o que já saiu hoje. */
  leftToday: Cents;
  /** Gasto variável de hoje até a última atualização (despesas menos estornos, sem recorrências). */
  spentToday: Cents;
  /** Dia em que o saldo fica mais apertado e que define o limite. */
  bindingDate: ISODate;
  /** Quantos dias, contando hoje, até bindingDate inclusive. */
  bindingDays: number;
  /** Média diária do gasto variável nos últimos 30 dias do histórico. */
  usualPerDay: Cents;
  /** Gasto variável dos últimos 7 dias do histórico, do mais antigo ao mais recente. */
  lastDays: { date: ISODate; spent: Cents }[];
  horizonDays: number;
}

export interface DailyInput {
  input: ProjectionInput;
  /** Primeiro dia do histórico variável (BuiltInput.historyStart). */
  historyStart: ISODate;
  /** Gasto variável datado de hoje, já descontado do saldo. */
  spentToday: Cents;
  horizonDays: number;
}

/** Divisão inteira com arredondamento para baixo, também para negativos. */
function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== 0n && a < 0n !== b < 0n ? q - 1n : q;
}

export function dailyAllowance({ input, historyStart, spentToday, horizonDays }: DailyInput): DailyAllowance {
  if (horizonDays < 1) throw new Error("horizonDays deve ser >= 1");
  const end = addDays(input.today, horizonDays - 1);
  const items = input.scheduled.filter((s) => s.date >= input.today && s.date <= end && (s.certain || s.amount < 0n));

  let balance = input.liquidBalance + spentToday;
  let best: { perDay: Cents; i: number } | null = null;
  for (let i = 0; i < horizonDays; i++) {
    const date = addDays(input.today, i);
    for (const s of items) if (s.date === date) balance += s.amount;
    const q = floorDiv(balance - input.reserve, BigInt(i + 1));
    if (!best || q < best.perDay) best = { perDay: q, i };
  }

  const h = input.variableHistory;
  const last30 = h.slice(-30);
  const histEnd = addDays(historyStart, h.length);
  const lastDays = h.slice(-7).map((spent, k, arr) => ({ date: addDays(histEnd, k - arr.length), spent }));

  return {
    perDay: best!.perDay,
    leftToday: best!.perDay - spentToday,
    spentToday,
    bindingDate: addDays(input.today, best!.i),
    bindingDays: best!.i + 1,
    usualPerDay: last30.length ? mean(last30) : 0n,
    lastDays,
    horizonDays,
  };
}

/** Gasto variável de um dia: despesas menos estornos, fora as transações recorrentes ou pontuais. */
export function variableSpentOn(
  txs: { date: ISODate; kind: string; amount: Cents; id: string; removedAt?: string | null; installmentTotal?: number | null }[],
  date: ISODate,
  excluded: Set<string>,
): Cents {
  let v = 0n;
  for (const t of txs) {
    if (t.removedAt || t.date !== date || excluded.has(t.id)) continue;
    if (t.installmentTotal && t.installmentTotal > 1) continue;
    if (t.kind === "expense") v += t.amount < 0n ? -t.amount : t.amount;
    else if (t.kind === "refund") v -= t.amount;
  }
  return v < 0n ? 0n : v;
}

