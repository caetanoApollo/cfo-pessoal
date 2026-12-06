/**
 * Tipos escolhidos pelo usuário. Uma escolha vale para uma transação (trava no banco) ou para todas
 * do mesmo destinatário e sentido (regra, aplicada também às que chegarem nos próximos syncs).
 * Transação travada passa pela reconciliação sem mudar; a outra ponta de um par desfeito volta a
 * ser classificada sozinha.
 */
import type { Tx, TxKind } from "../domain/types.js";
import { merchantKey } from "../engines/recurrence.js";

export const SETTING_KIND_RULES = "kind_rules";
/**
 * Gastos pontuais (compra de telefone, viagem): contam no mês, mas saem do histórico que estima o
 * gasto variável do dia a dia, porque não se repetem.
 */
export const SETTING_ONE_OFF_TX = "one_off_tx_ids";
export const USER_KINDS: TxKind[] = ["expense", "income", "transfer_internal", "investment_move", "card_payment", "refund"];

export interface KindRule {
  /** merchantKey + sentido, como "out|d:pagamento pix maria souza". */
  key: string;
  kind: TxKind;
  label: string;
}

export const ruleKey = (t: Pick<Tx, "merchantId" | "description" | "amount">) => `${t.amount < 0n ? "out" : "in"}|${merchantKey(t)}`;

/** Ligações que deixam de valer quando o usuário fixa outro tipo. */
export function withUserKind(t: Tx, kind: TxKind): Tx {
  return {
    ...t,
    kind,
    kindLocked: true,
    transferGroupId: kind === "transfer_internal" || kind === "card_payment" || kind === "investment_move" ? t.transferGroupId : null,
    refundOfId: kind === "refund" ? t.refundOfId : null,
  };
}

/** Aplica as regras às transações ainda não travadas; as travadas uma a uma têm precedência. */
export function applyKindRules(txs: Tx[], rules: KindRule[]): Tx[] {
  if (rules.length === 0) return txs;
  const byKey = new Map(rules.map((r) => [r.key, r.kind]));
  return txs.map((t) => {
    if (t.kindLocked || t.removedAt) return t;
    const kind = byKey.get(ruleKey(t));
    return kind ? withUserKind(t, kind) : t;
  });
}
