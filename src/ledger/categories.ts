/**
 * Categorias de gasto em português.
 *
 * Fonte: o código hierárquico de 8 dígitos que a Pluggy manda em cada transação (raw.categoryId,
 * ex.: "11010000" Eating out, "19050001" Gas stations). Os dois primeiros dígitos são o grupo; os
 * seguintes, o detalhe. Aqui viram um conjunto curto, pensado para ler o próprio gasto, não para
 * contabilidade. O usuário corrige por transação ou por destinatário; a correção sempre vence.
 */
import type { Tx } from "../domain/types.js";
import { ruleKey } from "./userKinds.js";

export const SETTING_CATEGORY_RULES = "category_rules";
export const SETTING_CATEGORY_TX = "category_tx";

export interface CategoryDef {
  key: string;
  label: string;
}

/** Ordem de exibição na correção manual. */
export const CATEGORIES: CategoryDef[] = [
  { key: "mercado", label: "Mercado" },
  { key: "restaurantes", label: "Restaurantes e bares" },
  { key: "delivery", label: "Delivery" },
  { key: "combustivel", label: "Combustível" },
  { key: "carro", label: "Carro" },
  { key: "transporte", label: "Uber e transporte" },
  { key: "compras", label: "Compras" },
  { key: "saude", label: "Saúde e farmácia" },
  { key: "bem_estar", label: "Academia e bem-estar" },
  { key: "lazer", label: "Lazer" },
  { key: "assinaturas", label: "Assinaturas e apps" },
  { key: "contas", label: "Contas e serviços" },
  { key: "educacao", label: "Educação" },
  { key: "seguros", label: "Seguros" },
  { key: "impostos", label: "Impostos e tarifas" },
  { key: "emprestimos", label: "Empréstimos" },
  { key: "pix_pessoas", label: "Pix e transferências" },
  { key: "viagem", label: "Viagem" },
  { key: "apostas", label: "Apostas" },
  { key: "outros", label: "Outros" },
];
const KEYS = new Set(CATEGORIES.map((c) => c.key));
export const isCategory = (k: unknown): k is string => typeof k === "string" && KEYS.has(k);
export const categoryLabel = (k: string | null | undefined) => CATEGORIES.find((c) => c.key === k)?.label ?? "Outros";

/** Do mais específico ao mais geral: o primeiro prefixo que casa decide. */
const PLUGGY: [string, string][] = [
  ["19050001", "combustivel"],
  ["1905", "carro"],
  ["1901", "transporte"],
  ["19", "transporte"],
  ["1102", "delivery"],
  ["11", "restaurantes"],
  ["10", "mercado"],
  ["08", "compras"],
  ["18", "saude"],
  ["0703", "bem_estar"],
  ["0704", "lazer"],
  ["0702", "educacao"],
  ["09", "assinaturas"],
  ["07", "contas"],
  ["17", "contas"],
  ["20", "seguros"],
  ["15", "impostos"],
  ["16", "impostos"],
  ["02", "emprestimos"],
  ["05", "pix_pessoas"],
  ["04", "pix_pessoas"],
  ["12", "viagem"],
  ["14", "apostas"],
];

export function fromPluggyCategory(code: string | null | undefined): string | null {
  if (!code) return null;
  // Os códigos de seguro vêm às vezes com 9 dígitos ("200100000"): o grupo continua nos 2 primeiros.
  for (const [prefix, key] of PLUGGY) if (code.startsWith(prefix)) return key;
  return null;
}

/** Sem código da Pluggy (demonstração, lançamento antigo): palavras do próprio texto. */
const WORDS: [RegExp, string][] = [
  [/SUPERMERC|MERCADO|ATACAD|MERCEARIA|HORTI|PADARIA/i, "mercado"],
  [/IFOOD|IFD\*|RAPPI|DELIVERY/i, "delivery"],
  [/RESTAUR|LANCHE|BURGER|BURGUER|PIZZ|CAFE|BAR |CHOPP|GASTRO|SUSHI/i, "restaurantes"],
  [/POSTO|COMBUST|SHELL|IPIRANGA|PETROBRAS/i, "combustivel"],
  [/UBER|99 ?APP|TAXI/i, "transporte"],
  [/FARMAC|DROGA|PANVEL|RAIA/i, "saude"],
  [/NETFLIX|SPOTIFY|APPLE\.COM|GOOGLE|MICROSOFT|ANTHROPIC|OPENAI|AMAZON PRIME|XBOX/i, "assinaturas"],
  [/ENERGIA|CELESC|CEEE|RGE|AGUA|CORSAN|VIVO|CLARO|TIM |INTERNET/i, "contas"],
  [/ALUGUEL|CONDOMIN/i, "contas"],
  [/SEGUR/i, "seguros"],
  [/IOF|TARIFA|DARF|RECEITA FED/i, "impostos"],
  [/PIX|TED|TRANSFER/i, "pix_pessoas"],
];

export function guessCategory(description: string): string {
  for (const [re, key] of WORDS) if (re.test(description)) return key;
  return "outros";
}

export interface CategoryRule {
  key: string;
  category: string;
  label: string;
}

/**
 * Categoria final de cada transação: correção da própria transação, depois regra do destinatário,
 * depois o código da Pluggy, depois as palavras do texto. Só faz sentido para gasto; o resto
 * recebe a categoria também, mas a análise filtra por tipo.
 */
export function assignCategories(
  txs: Tx[],
  source: Map<string, string | null>,
  rules: CategoryRule[],
  perTx: Record<string, string>,
): Tx[] {
  const byKey = new Map(rules.map((r) => [r.key, r.category]));
  return txs.map((t) => {
    const pluggy = fromPluggyCategory(source.get(t.id));
    const guess = guessCategory(t.description);
    // A Pluggy marca todo Pix como transferência, inclusive o pago num posto ou mercado. Quando o
    // texto aponta um ramo, o ramo vence.
    const auto = pluggy === "pix_pessoas" && guess !== "pix_pessoas" && guess !== "outros" ? guess : (pluggy ?? guess);
    const cat = perTx[t.id] ?? byKey.get(ruleKey(t)) ?? auto;
    return { ...t, categoryId: cat };
  });
}
