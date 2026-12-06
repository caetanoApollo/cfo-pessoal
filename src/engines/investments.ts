/**
 * Carteira de investimentos: cada aplicação que a Pluggy devolve (renda fixa, fundos, ações, FIIs,
 * ETFs, previdência, COE), agrupada por classe, com rentabilidade, vencimentos e concentração.
 * Tudo em centavos e determinístico; nada aqui busca cotação: o valor é o que a instituição informou.
 */
import type { Cents } from "../domain/money.js";
import { addMonths, diffDays, type ISODate } from "../domain/dates.js";

export interface Investment {
  id: string;
  itemId: string;
  /** Banco ou corretora de onde veio. */
  institution: string;
  name: string;
  /** Código do ativo (ticker) ou, em fundos, o CNPJ do fundo. */
  code: string | null;
  isin: string | null;
  /** Tipo da Pluggy: FIXED_INCOME, SECURITY, MUTUAL_FUND, EQUITY, ETF, COE ou OTHER. */
  type: string;
  subtype: string | null;
  /** Saldo líquido de hoje, depois de impostos e taxas. É o valor que conta no patrimônio. */
  balance: Cents;
  /** Valor bruto, com impostos. */
  gross: Cents | null;
  /** Quanto foi aplicado. */
  invested: Cents | null;
  /** true quando "invested" foi informado por você na tela (o banco não informa ou informa errado). */
  investedManual?: boolean;
  /** Lucro informado pela instituição; null quando ela não informa (Open Finance não informa). */
  profit: Cents | null;
  /** Disponível para resgate agora. */
  withdrawable: Cents | null;
  /** IR mais IOF. */
  taxes: Cents | null;
  quantity: number | null;
  /** Valor da cota ou da ação na data de referência. */
  unitValue: number | null;
  /** Data de referência do valor. */
  date: ISODate | null;
  dueDate: ISODate | null;
  issueDate: ISODate | null;
  /** Percentual do indexador, como 100 em 100% do CDI. */
  rate: number | null;
  rateType: string | null;
  /** Taxa fixa ao ano, como 6 em IPCA + 6%. */
  fixedAnnualRate: number | null;
  issuer: string | null;
  lastMonthRate: number | null;
  lastTwelveMonthsRate: number | null;
  annualRate: number | null;
  status: string | null;
}

export type InvestmentClass = "fixed" | "treasury" | "funds" | "stocks" | "reits" | "etf" | "bdr" | "pension" | "coe" | "other";

export const CLASS_LABEL: Record<InvestmentClass, string> = {
  fixed: "Renda fixa",
  treasury: "Tesouro Direto",
  funds: "Fundos",
  stocks: "Ações",
  reits: "Fundos imobiliários",
  etf: "ETFs",
  bdr: "BDRs",
  pension: "Previdência",
  coe: "COE",
  other: "Outros",
};

const SUBTYPE_LABEL: Record<string, string> = {
  CDB: "CDB",
  LCI: "LCI",
  LCA: "LCA",
  LC: "LC",
  LIG: "LIG",
  LF: "LF",
  CRI: "CRI",
  CRA: "CRA",
  DEBENTURES: "Debênture",
  TREASURY: "Tesouro",
  RETIREMENT: "Previdência",
  PGBL: "PGBL",
  VGBL: "VGBL",
  INVESTMENT_FUND: "Fundo",
  STOCK_FUND: "Fundo de ações",
  MULTIMARKET_FUND: "Multimercado",
  EXCHANGE_FUND: "Fundo cambial",
  FIXED_INCOME_FUND: "Fundo de renda fixa",
  FIP_FUND: "FIP",
  OFFSHORE_FUND: "Fundo no exterior",
  ETF_FUND: "Fundo de ETF",
  STOCK: "Ação",
  BDR: "BDR",
  REAL_ESTATE_FUND: "FII",
  DERIVATIVES: "Derivativo",
  OPTION: "Opção",
  ETF: "ETF",
  STRUCTURED_NOTE: "COE",
};

/** Classe de exibição a partir do tipo e subtipo da Pluggy. */
export function classOf(i: Pick<Investment, "type" | "subtype">): InvestmentClass {
  const s = i.subtype ?? "";
  if (s === "TREASURY") return "treasury";
  if (s === "REAL_ESTATE_FUND") return "reits";
  if (s === "BDR") return "bdr";
  switch (i.type) {
    case "FIXED_INCOME":
      return "fixed";
    case "MUTUAL_FUND":
      return "funds";
    case "EQUITY":
      return "stocks";
    case "ETF":
      return "etf";
    case "SECURITY":
      return "pension";
    case "COE":
      return "coe";
    default:
      return "other";
  }
}

export const subtypeLabel = (i: Pick<Investment, "type" | "subtype">) => (i.subtype ? (SUBTYPE_LABEL[i.subtype] ?? i.subtype) : CLASS_LABEL[classOf(i)]);

const pctText = (v: number) => `${v.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`;
const INDEX_LABEL: Record<string, string> = { CDI: "CDI", SELIC: "Selic", IPCA: "IPCA", IGPM: "IGP-M", DOLAR: "dólar", EURO: "euro" };

/**
 * Taxa contratada em texto: "102% do CDI", "IPCA + 6%", "CDI + 1,5%", "Pré 12,5% a.a.".
 * Segue a documentação da Pluggy: rate é o percentual do indexador e fixedAnnualRate a parte fixa.
 */
export function rateLabel(i: Pick<Investment, "rate" | "rateType" | "fixedAnnualRate">): string | null {
  const idx = i.rateType ? (INDEX_LABEL[i.rateType] ?? i.rateType) : null;
  const fixed = i.fixedAnnualRate && i.fixedAnnualRate > 0 ? i.fixedAnnualRate : null;
  if (idx) {
    const share = i.rate && i.rate !== 100 ? `${pctText(i.rate)} do ${idx}` : idx;
    return fixed ? `${share} + ${pctText(fixed)}` : i.rate && i.rate !== 100 ? share : `100% do ${idx}`;
  }
  if (fixed) return `Pré ${pctText(fixed)} a.a.`;
  return null;
}

/** Lucro: o informado ou, sem ele, saldo menos o aplicado. `estimated` diz qual dos dois. */
export function profitOf(i: Investment): { value: Cents; estimated: boolean; pct: number | null } | null {
  if (i.profit !== null) return { value: i.profit, estimated: false, pct: i.invested && i.invested > 0n ? Number((i.profit * 10000n) / i.invested) / 100 : null };
  if (i.invested !== null && i.invested > 0n) {
    const v = i.balance - i.invested;
    return { value: v, estimated: true, pct: Number((v * 10000n) / i.invested) / 100 };
  }
  return null;
}

export interface ClassSlice {
  cls: InvestmentClass;
  label: string;
  total: Cents;
  share: number;
  items: Investment[];
}

export interface Maturity {
  inv: Investment;
  dueDate: ISODate;
  days: number;
}

export interface Portfolio {
  total: Cents;
  /** Soma do aplicado nas posições em que a instituição informa; null se nenhuma informa. */
  invested: Cents | null;
  /** Lucro somado só das posições com aplicado conhecido. */
  profit: Cents | null;
  profitCoverage: number;
  classes: ClassSlice[];
  byInstitution: { name: string; total: Cents; share: number }[];
  /** Vencimentos nos próximos 12 meses, do mais próximo ao mais distante. */
  maturities: Maturity[];
  /** Maior posição e a fatia dela no total. */
  largest: { inv: Investment; share: number } | null;
  /** Fatia que dá para resgatar hoje (liquidez), quando a instituição informa. */
  liquid: Cents | null;
  count: number;
  asOf: ISODate | null;
}

const share = (part: Cents, whole: Cents) => (whole > 0n ? Number((part * 10000n) / whole) / 10000 : 0);

export function portfolio(list: Investment[], today: ISODate): Portfolio {
  const active = list.filter((i) => i.status !== "TOTAL_WITHDRAWAL" && i.balance !== 0n);
  const total = active.reduce((s, i) => s + i.balance, 0n);
  const byClass = new Map<InvestmentClass, Investment[]>();
  for (const i of active) byClass.set(classOf(i), [...(byClass.get(classOf(i)) ?? []), i]);
  const classes = [...byClass]
    .map(([cls, items]) => {
      const t = items.reduce((s, i) => s + i.balance, 0n);
      return { cls, label: CLASS_LABEL[cls], total: t, share: share(t, total), items: items.sort((a, b) => (b.balance > a.balance ? 1 : b.balance < a.balance ? -1 : 0)) };
    })
    .sort((a, b) => (b.total > a.total ? 1 : -1));
  const inst = new Map<string, Cents>();
  for (const i of active) inst.set(i.institution, (inst.get(i.institution) ?? 0n) + i.balance);
  const withCost = active.filter((i) => i.invested !== null && i.invested > 0n);
  const profits = withCost.map((i) => profitOf(i)!.value);
  const limit = addMonths(today, 12);
  const maturities = active
    .filter((i) => i.dueDate && i.dueDate >= today && i.dueDate <= limit)
    .map((i) => ({ inv: i, dueDate: i.dueDate!, days: diffDays(today, i.dueDate!) }))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const biggest = [...active].sort((a, b) => (b.balance > a.balance ? 1 : -1))[0];
  const withdrawable = active.filter((i) => i.withdrawable !== null);
  const dates = active.map((i) => i.date).filter((d): d is ISODate => !!d).sort();
  return {
    total,
    invested: withCost.length ? withCost.reduce((s, i) => s + i.invested!, 0n) : null,
    profit: withCost.length ? profits.reduce((s, v) => s + v, 0n) : null,
    profitCoverage: share(
      withCost.reduce((s, i) => s + i.balance, 0n),
      total,
    ),
    classes,
    byInstitution: [...inst].map(([name, t]) => ({ name, total: t, share: share(t, total) })).sort((a, b) => (b.total > a.total ? 1 : -1)),
    maturities,
    largest: biggest ? { inv: biggest, share: share(biggest.balance, total) } : null,
    liquid: withdrawable.length ? withdrawable.reduce((s, i) => s + i.withdrawable!, 0n) : null,
    count: active.length,
    asOf: dates.at(-1) ?? null,
  };
}

/**
 * Resumo em texto da carteira, para o assistente de IA. Só números agregados e nomes de produtos;
 * nada de CPF, número de conta ou identificador da Pluggy.
 */
export function portfolioText(p: Portfolio, fmt: (c: Cents) => string): string {
  const lines = [`Total investido hoje: ${fmt(p.total)} em ${p.count} aplicações${p.asOf ? ` (valores de ${p.asOf})` : ""}.`];
  if (p.invested !== null && p.profit !== null)
    lines.push(`Aplicado (nas posições que informam): ${fmt(p.invested)}; resultado: ${fmt(p.profit)} (cobre ${Math.round(p.profitCoverage * 100)}% da carteira).`);
  if (p.liquid !== null) lines.push(`Disponível para resgate agora: ${fmt(p.liquid)}.`);
  lines.push("Por classe:");
  for (const c of p.classes) {
    lines.push(`- ${c.label}: ${fmt(c.total)} (${(c.share * 100).toFixed(1)}%)`);
    for (const i of c.items) {
      const r = rateLabel(i);
      const pr = profitOf(i);
      lines.push(
        `  - ${i.name}${i.code ? ` [${i.code}]` : ""}: ${fmt(i.balance)}; ${subtypeLabel(i)}${i.issuer ? `, emissor ${i.issuer}` : ""}${r ? `, ${r}` : ""}${i.dueDate ? `, vence ${i.dueDate}` : ""}${
          pr ? `, resultado ${fmt(pr.value)}${pr.pct !== null ? ` (${pr.pct.toFixed(2)}%)` : ""}${pr.estimated ? " estimado" : ""}` : ""
        }${i.lastTwelveMonthsRate !== null ? `, 12 meses ${i.lastTwelveMonthsRate}%` : ""}; ${i.institution}`,
      );
    }
  }
  if (p.maturities.length) lines.push(`Vencimentos em 12 meses: ${p.maturities.map((m) => `${m.inv.name} em ${m.dueDate} (${fmt(m.inv.balance)})`).join("; ")}.`);
  return lines.join("\n");
}
