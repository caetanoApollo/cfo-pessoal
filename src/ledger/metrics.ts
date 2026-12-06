import { abs, sum, type Cents } from "../domain/money.js";
import { monthOf } from "../domain/dates.js";
import type { Account, Tx } from "../domain/types.js";

const active = (t: Tx) => !t.removedAt;
const competenceMonth = (t: Tx) => monthOf(t.competence ?? t.date);

export interface MonthTotals {
  month: string;
  income: Cents;
  /** Despesas líquidas de estorno. Não inclui fatura paga, transferência nem aplicação. */
  spent: Cents;
  net: Cents;
  /** null quando não houve receita no mês. */
  savingsRate: number | null;
}

export function monthTotals(txs: Tx[], month: string): MonthTotals {
  const inMonth = txs.filter((t) => active(t) && competenceMonth(t) === month);
  const income = sum(inMonth.filter((t) => t.kind === "income").map((t) => t.amount));
  const expenses = sum(inMonth.filter((t) => t.kind === "expense").map((t) => abs(t.amount)));
  const refunds = sum(inMonth.filter((t) => t.kind === "refund").map((t) => t.amount));
  const spent = expenses - refunds;
  const net = income - spent;
  // Taxa em pontos base inteiros para evitar float sobre bigint; só a divisão final é number.
  const savingsRate = income > 0n ? Number((net * 10_000n) / income) / 10_000 : null;
  return { month, income, spent, net, savingsRate };
}

export interface BalanceInput {
  accountId: string;
  /** Saldo na convenção do ledger: cartão e dívidas negativos. */
  balance: Cents;
}

export interface ManualEntry {
  name: string;
  value: Cents;
}

export interface NetWorth {
  /** contas correntes, poupança e investimentos, mais ativos manuais */
  gross: Cents;
  /** dívida de cartão, empréstimos de contas e passivos manuais */
  liabilities: Cents;
  net: Cents;
  liquid: Cents;
}

/**
 * Patrimônio bruto = contas + investimentos + ativos manuais.
 * Patrimônio líquido = bruto menos dívida de cartão e dívidas.
 * O saldo de cartão negativo entra como obrigação; nunca é descontado do saldo da conta
 * antes de a fatura ser paga.
 */
export function netWorth(
  accounts: Account[],
  balances: BalanceInput[],
  manualAssets: ManualEntry[] = [],
  manualLiabilities: ManualEntry[] = [],
): NetWorth {
  const type = new Map(accounts.map((a) => [a.id, a.type]));
  let assets = 0n;
  let debt = 0n;
  let liquid = 0n;
  for (const b of balances) {
    const t = type.get(b.accountId);
    if (!t) throw new Error(`Conta desconhecida: ${b.accountId}`);
    if (t === "credit_card" || t === "loan") {
      if (b.balance < 0n) debt += -b.balance;
      else assets += b.balance; // crédito a favor no cartão
    } else {
      assets += b.balance;
      if (t === "checking" || t === "savings") liquid += b.balance;
    }
  }
  const gross = assets + sum(manualAssets.map((m) => m.value));
  const liabilities = debt + sum(manualLiabilities.map((m) => m.value));
  return { gross, liabilities, net: gross - liabilities, liquid };
}

/** Saldo de uma conta pela soma do ledger a partir de um saldo inicial, para conferir com o snapshot do banco. */
export function ledgerBalance(txs: Tx[], accountId: string, opening: Cents = 0n): Cents {
  return opening + sum(txs.filter((t) => active(t) && t.accountId === accountId).map((t) => t.amount));
}
