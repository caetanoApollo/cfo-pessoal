import { parseCents } from "../src/domain/money.js";
import type { Account, Tx } from "../src/domain/types.js";

export const accounts: Account[] = [
  { id: "cc", type: "checking", name: "Conta Sicredi" },
  { id: "sv", type: "savings", name: "Poupança" },
  { id: "card", type: "credit_card", name: "Cartão" },
  { id: "inv", type: "investment", name: "Investimentos" },
];

let n = 0;
export function tx(accountId: string, date: string, amount: string, description: string, extra: Partial<Tx> = {}): Tx {
  n++;
  return {
    id: `t${n}`,
    accountId,
    externalId: `e${n}`,
    date,
    amount: parseCents(amount),
    description,
    kind: "unclassified",
    ...extra,
  };
}
