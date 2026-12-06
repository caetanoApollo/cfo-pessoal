import { abs, max, type Cents } from "../domain/money.js";
import { addDays, diffDays, type ISODate } from "../domain/dates.js";
import type { Account, CardBill, Tx } from "../domain/types.js";
import type { BalanceInput } from "../ledger/metrics.js";
import { calibrationFrom, type ProjectionInput, type ScheduledItem } from "./projection.js";
import { closingOf } from "./card.js";

/** Dias do histórico longo: um ano e um mês, para o mesmo período do ano passado existir. */
export const LONG_HISTORY_DAYS = 400;

export interface CardCycle {
  accountId: string;
  /** Vencimento da próxima fatura ainda não fechada. */
  nextDueDate: ISODate;
  /**
   * Gasto já feito no ciclo aberto, calculado pelas transações. Quando informado, substitui a
   * estimativa "dívida pelo saldo menos faturas fechadas", que depende de o saldo do emissor
   * incluir ou não parcelas futuras.
   */
  unbilled?: Cents;
}

export interface BuildArgs {
  today: ISODate;
  accounts: Account[];
  /** Ledger já reconciliado. */
  txs: Tx[];
  balances: BalanceInput[];
  /** Faturas fechadas e não pagas. */
  bills: CardBill[];
  cards: CardCycle[];
  /** Parcelas futuras de compras já feitas, como saídas (negativas). */
  futureInstallments: ScheduledItem[];
  /** Recorrências expandidas e outros compromissos manuais. */
  scheduled: ScheduledItem[];
  /** Transações que pertencem a uma recorrência e por isso não entram no gasto variável. */
  recurringTxIds: Set<string>;
  reserve: Cents;
  horizonDays: number;
  historyDays?: number;
  /**
   * Último dia com dado conhecido. O histórico de gasto termina nele, e não em hoje: se a
   * sincronização parar, dias sem leitura não podem virar dias de gasto zero.
   */
  historyEnd?: ISODate;
}

export interface BuiltInput {
  input: ProjectionInput;
  /** Quanto de cada cartão virou obrigação e por qual caminho, para a tela de decomposição. */
  cardObligations: { accountId: string; billed: Cents; unbilled: Cents; installments: Cents }[];
  historyStart: ISODate;
}

/**
 * Monta a entrada da projeção sem contar nada duas vezes.
 *
 * Saldo: só contas corrente e poupança. A dívida do cartão não é descontada dele; vira obrigação
 * na data de vencimento.
 *
 * Cartão: a dívida atual (saldo negativo) é dividida em faturas fechadas não pagas, que vencem na
 * data delas, e no restante já gasto no ciclo aberto, que vence em nextDueDate. Parcelas futuras de
 * compras já feitas vão como itens próprios; assume-se que o saldo do cartão não as inclui
 * (premissa a confirmar na sondagem).
 *
 * Gasto variável: despesas líquidas de estorno por dia, sem recorrências e sem parcelas (ambas já
 * estão na agenda). Compra no cartão conta na data da compra. A previsão desconta a compra futura no
 * dia em que ela acontece, antes do pagamento real da fatura: erra para o lado seguro.
 */
export function buildProjectionInput(a: BuildArgs): BuiltInput {
  const type = new Map(a.accounts.map((x) => [x.id, x.type]));
  let liquid = 0n;
  const cardObligations: BuiltInput["cardObligations"] = [];
  const scheduled: ScheduledItem[] = [...a.scheduled, ...a.futureInstallments];

  for (const b of a.balances) {
    const t = type.get(b.accountId);
    if (t === "checking" || t === "savings") liquid += b.balance;
  }

  for (const card of a.cards) {
    const bal = a.balances.find((b) => b.accountId === card.accountId)?.balance ?? 0n;
    const debt = bal < 0n ? -bal : 0n;
    // Só fatura já fechada é obrigação própria; a do ciclo atual entra pelo valor do ciclo aberto.
    const open = a.bills.filter((b) => b.accountId === card.accountId && !b.paidAt && b.dueDate >= a.today && closingOf(b) < a.today);
    let billed = 0n;
    for (const bill of open) {
      const due = bill.outstanding ?? bill.total;
      if (due <= 0n) continue;
      billed += due;
      scheduled.push({ id: `bill:${bill.id}`, date: bill.dueDate, amount: -due, label: "Fatura do cartão", certain: true });
    }
    const unbilled = card.unbilled ?? max(0n, debt - billed);
    if (unbilled > 0n) {
      scheduled.push({ id: `cycle:${card.accountId}`, date: card.nextDueDate, amount: -unbilled, label: "Fatura em aberto", certain: true });
    }
    const installments = a.futureInstallments.filter((i) => !i.accountId || i.accountId === card.accountId).reduce((s, i) => s + abs(i.amount), 0n);
    cardObligations.push({ accountId: card.accountId, billed, unbilled, installments });
  }

  const historyDays = a.historyDays ?? 180;
  // Fim exclusivo: o dia seguinte ao último dado conhecido, nunca depois de hoje.
  const historyEndExclusive = a.historyEnd && a.historyEnd < a.today ? addDays(a.historyEnd, 1) : a.today;
  const firstTx = a.txs.filter((t) => !t.removedAt).reduce<ISODate | null>((m, t) => (!m || t.date < m ? t.date : m), null);
  // Histórico longo (até LONG_HISTORY_DAYS) só para sazonalidade e conferência da previsão; a
  // previsão usa os últimos historyDays.
  const windowStart = addDays(historyEndExclusive, -Math.max(historyDays, LONG_HISTORY_DAYS));
  const historyStart = firstTx && firstTx > windowStart ? firstTx : windowStart;
  const days = Math.max(0, diffDays(historyStart, historyEndExclusive));
  const daily: Cents[] = Array.from({ length: days }, () => 0n);
  for (const t of a.txs) {
    if (t.removedAt || a.recurringTxIds.has(t.id)) continue;
    if (t.installmentTotal && t.installmentTotal > 1) continue;
    const idx = diffDays(historyStart, t.date);
    if (idx < 0 || idx >= days) continue;
    if (t.kind === "expense") daily[idx]! += abs(t.amount);
    else if (t.kind === "refund") daily[idx]! -= t.amount;
  }
  // Estorno num dia sem compra não gera gasto negativo.
  const longHistory = daily.map((v) => (v < 0n ? 0n : v));
  const variableHistory = longHistory.slice(-historyDays);
  const recentStart = addDays(historyEndExclusive, -historyDays);

  return {
    input: {
      today: a.today,
      liquidBalance: liquid,
      reserve: a.reserve,
      scheduled,
      variableHistory,
      longHistory,
      horizonDays: a.horizonDays,
      calibration: calibrationFrom(longHistory, a.horizonDays, historyDays),
    },
    cardObligations,
    historyStart: historyStart > recentStart ? historyStart : recentStart,
  };
}
