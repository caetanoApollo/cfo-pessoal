import { abs, formatBRL, type Cents } from "../domain/money.js";
import { addDays, addMonths, type ISODate } from "../domain/dates.js";
import type { CardBill, Tx } from "../domain/types.js";
import type { CardCycle } from "./inputs.js";
import type { ScheduledItem } from "./projection.js";
import { merchantKey } from "./recurrence.js";

/** Quando a fatura não traz a data de fechamento, assume-se fechamento 7 dias antes do vencimento. */
export const ASSUMED_CLOSE_TO_DUE_DAYS = 7;

export interface CardAnalysis {
  cycle: CardCycle;
  futureInstallments: ScheduledItem[];
  lastClosing: ISODate | null;
  closedUnpaid: CardBill[];
  warnings: string[];
}

export const closingOf = (b: CardBill) => b.closingDate ?? addDays(b.dueDate, -ASSUMED_CLOSE_TO_DUE_DAYS);

/**
 * Estado do cartão derivado das faturas e das transações, sem depender do que o emissor chama de
 * saldo (que pode ou não incluir parcelas futuras).
 *
 * - ciclo aberto: compras e estornos depois do último fechamento, que ainda não estão em fatura
 * - vencimento do ciclo aberto: um mês depois do vencimento da última fatura fechada
 * - parcelas futuras: para cada compra parcelada, as parcelas que faltam depois da última vista
 */
/** Diferença abaixo da qual a dívida do banco é tratada como explicada pelas transações. */
export const UNEXPLAINED_DEBT_TOLERANCE: Cents = 100n;

/**
 * bankDebt: dívida informada pelo emissor (limite usado), positiva. No Brasil o limite usado inclui
 * as parcelas futuras de compras parceladas, por isso elas são descontadas antes de comparar.
 */
export function analyzeCard(accountId: string, txs: Tx[], bills: CardBill[], today: ISODate, dueDateHint?: ISODate | null, bankDebt?: Cents | null): CardAnalysis {
  const warnings: string[] = [];
  const mine = bills.filter((b) => b.accountId === accountId).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const closed = mine.filter((b) => closingOf(b) < today);
  if (mine.some((b) => !b.closingDate)) warnings.push(`Fatura sem data de fechamento no cartão ${accountId}: assumido ${ASSUMED_CLOSE_TO_DUE_DAYS} dias antes do vencimento.`);
  const lastClosed = closed.at(-1) ?? null;
  const lastClosing = lastClosed ? closingOf(lastClosed) : null;
  const closedIds = new Set(closed.map((b) => b.id));

  let nextDueDate: ISODate;
  if (lastClosed) nextDueDate = addMonths(lastClosed.dueDate, 1);
  else if (dueDateHint) nextDueDate = dueDateHint >= today ? dueDateHint : addMonths(dueDateHint, 1);
  else {
    nextDueDate = addDays(today, 30);
    warnings.push(`Cartão ${accountId} sem faturas nem data de vencimento: ciclo aberto assumido para daqui a 30 dias.`);
  }

  const cardTxs = txs.filter((t) => t.accountId === accountId && !t.removedAt && t.date <= today);
  let unbilled: Cents | undefined;
  if (lastClosing) {
    let sum = 0n;
    for (const t of cardTxs) {
      if (t.kind !== "expense" && t.kind !== "refund") continue;
      if (t.billId && closedIds.has(t.billId)) continue;
      if (t.date <= lastClosing) continue;
      sum += t.amount;
    }
    unbilled = sum < 0n ? -sum : 0n;
  } else {
    warnings.push(`Cartão ${accountId} sem fatura fechada: ciclo aberto estimado pelo saldo do emissor.`);
  }

  // Parcelas: a mais recente de cada compra define as que faltam.
  const latest = new Map<string, Tx>();
  for (const t of cardTxs) {
    if (!t.installmentNumber || !t.installmentTotal || t.installmentTotal <= 1 || t.kind !== "expense") continue;
    const k = `${merchantKey(t)}|${t.installmentTotal}|${abs(t.amount)}`;
    const cur = latest.get(k);
    if (!cur || t.installmentNumber > cur.installmentNumber!) latest.set(k, t);
  }
  const futureInstallments: ScheduledItem[] = [];
  for (const [k, t] of latest) {
    const n = t.installmentNumber!;
    const total = t.installmentTotal!;
    if (n >= total) continue;
    const bill = (t.billId && mine.find((b) => b.id === t.billId)) || (lastClosing && t.date <= lastClosing ? mine.find((b) => closingOf(b) >= t.date) : null);
    const baseDue = bill ? bill.dueDate : nextDueDate;
    for (let i = n + 1; i <= total; i++) {
      const due = addMonths(baseDue, i - n);
      if (due < today) continue;
      futureInstallments.push({
        id: `inst:${k}:${i}`,
        date: due,
        amount: -abs(t.amount),
        label: `${t.description.replace(/\s*\d+\/\d+\s*$/, "")} ${i}/${total}`,
        certain: true,
        accountId,
      });
    }
  }

  const closedUnpaid = closed.filter((b) => !b.paidAt && b.dueDate >= today);

  // O feed de transações do cartão pode vir incompleto (visto no MeuPluggy: meses de fatura com
  // uma ou duas transações). Quando a dívida do banco não é explicada, o ciclo aberto usa o que
  // falta explicar, para o Livre não ignorar dinheiro já gasto.
  if (bankDebt != null && bankDebt > 0n) {
    const owedOnBills = closedUnpaid.reduce((s, b) => s + (b.outstanding ?? b.total), 0n);
    const owedInstallments = futureInstallments.reduce((s, i) => s + abs(i.amount), 0n);
    const implied = bankDebt - owedOnBills - owedInstallments;
    const fromTxs = unbilled ?? 0n;
    if (implied - fromTxs > UNEXPLAINED_DEBT_TOLERANCE) {
      warnings.push(
        `Cartão ${accountId}: o banco informa dívida de ${formatBRL(bankDebt)}, mas faturas fechadas, parcelas futuras e compras lidas explicam ${formatBRL(bankDebt - implied + fromTxs)}. ` +
          `O ciclo aberto usa ${formatBRL(implied)} pela dívida do banco, com vencimento em ${nextDueDate}.`,
      );
      unbilled = implied;
    }
  }

  return {
    cycle: { accountId, nextDueDate, unbilled },
    futureInstallments: futureInstallments.sort((a, b) => a.date.localeCompare(b.date)),
    lastClosing,
    closedUnpaid,
    warnings,
  };
}
