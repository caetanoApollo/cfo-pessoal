import type { Cents } from "./money.js";
import type { ISODate } from "./dates.js";

export type AccountType =
  | "checking"
  | "savings"
  | "credit_card"
  | "investment"
  | "loan"
  | "manual";

export interface Account {
  id: string;
  type: AccountType;
  name: string;
}

/**
 * Classificação que impede a contagem dupla.
 * - expense / income: entram em orçamento e taxa de poupança
 * - transfer_internal: par entre contas próprias, nem gasto nem receita
 * - card_payment: pagamento de fatura (a compra já foi contada no cartão)
 * - investment_move: aplicação ou resgate, muda a forma do patrimônio e não o tamanho
 * - refund: estorno, abate a categoria da compra original
 * - unclassified: ainda não passou pela reconciliação
 */
export type TxKind =
  | "expense"
  | "income"
  | "transfer_internal"
  | "card_payment"
  | "investment_move"
  | "refund"
  | "unclassified";

/**
 * Convenção única de sinal, válida para todo tipo de conta:
 * valor negativo reduz o valor da conta, positivo aumenta.
 * Em cartão, compra é negativa (cresce a dívida) e pagamento de fatura é positivo.
 */
export interface Tx {
  id: string;
  accountId: string;
  /** ID no provedor; chave de idempotência junto com accountId. */
  externalId: string;
  /** Data do lançamento. */
  date: ISODate;
  /** Data de competência (ex.: mês em que a compra no cartão pertence). Padrão: date. */
  competence?: ISODate;
  amount: Cents;
  description: string;
  kind: TxKind;
  /** Quando true, o usuário fixou o kind e a reconciliação não o altera. */
  kindLocked?: boolean;
  transferGroupId?: string | null;
  billId?: string | null;
  refundOfId?: string | null;
  merchantId?: string | null;
  /** Nome do estabelecimento quando a Pluggy manda (merchant.name). Só para a tela. */
  merchantName?: string | null;
  /** CNPJ do estabelecimento quando a Pluggy manda (merchant.cnpj). */
  merchantCnpj?: string | null;
  categoryId?: string | null;
  installmentNumber?: number | null;
  installmentTotal?: number | null;
  /** Marca de remoção na origem; nunca apagamos. */
  removedAt?: string | null;
}

export interface CardBill {
  id: string;
  accountId: string;
  /** A API pode não informar o fechamento. */
  closingDate: ISODate | null;
  dueDate: ISODate;
  total: Cents;
  paidAt?: ISODate | null;
  paymentTransactionId?: string | null;
  /** Quanto ainda falta pagar quando houve pagamento parcial. Ausente: o total. */
  outstanding?: Cents | null;
}
