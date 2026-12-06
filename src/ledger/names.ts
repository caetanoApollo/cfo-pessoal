/**
 * Nome comercial de cada lugar. O banco manda o texto da maquininha, quase sempre a razão social
 * cortada em 21 caracteres ("LOCATELLI BASEGIO CONT"), e no débito não vem CNPJ para descobrir o
 * nome fantasia. Ordem de preferência para a tela:
 *   1. o nome que o usuário deu ao lugar (vale para todas as compras dele, inclusive as próximas);
 *   2. o nome fantasia do CNPJ, consultado na BrasilAPI (ver ingest/cnpj.ts);
 *   3. o nome que a Pluggy mandou em merchant.name, quando manda;
 *   4. a descrição limpa por describeTx.
 * Nada disso muda o ledger: o texto cru continua sendo a chave de regras e da reconciliação.
 */
import type { Tx } from "../domain/types.js";
import { merchantKey } from "../engines/recurrence.js";
import { describeTx, titleCaseName } from "./describe.js";
import { cnpjOf } from "./cnpj.js";

export const SETTING_NAME_RULES = "name_rules";

export interface NameRule {
  /** merchantKey do lugar: o mesmo para entrada e saída (compra e estorno ficam com o mesmo nome). */
  key: string;
  name: string;
  /** Descrição crua de quando a regra foi criada, para o usuário reconhecer a regra depois. */
  label: string;
}

export const nameKey = (t: Pick<Tx, "merchantId" | "description">) => merchantKey(t);

/** Limpa o que o usuário digitou: espaços, tamanho e caracteres de controle. */
export function cleanUserName(s: string): string {
  return s
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
}

export function displayName(
  t: Pick<Tx, "merchantId" | "description" | "merchantName" | "merchantCnpj">,
  names: Record<string, string> = {},
  cnpjNames: Record<string, string> = {},
): string {
  const own = names[nameKey(t)];
  if (own) return own;
  const cnpj = cnpjOf(t);
  const fantasia = cnpj ? cnpjNames[cnpj] : undefined;
  if (fantasia) return titleCaseName(fantasia);
  if (t.merchantName) return cleanUserName(t.merchantName);
  return describeTx(t.description).title;
}
