/**
 * Números da aba Análise. Tudo determinístico e em centavos.
 *
 * Gasto aqui é o que saiu de verdade: despesa menos estorno. Fatura, transferência entre contas
 * e investimento não entram (já foram tirados pela reconciliação). Gasto pontual entra, porque
 * aconteceu; quem quiser tirá-lo da previsão marca como pontual, e isso vale só para a projeção.
 * Estorno abate a categoria da compra original quando ela é conhecida.
 */
import { addDays, diffDays, monthOf, parseDate, type ISODate } from "../domain/dates.js";
import type { Cents } from "../domain/money.js";
import type { Tx } from "../domain/types.js";

export interface SpendEntry {
  /** Id da transação; numa compra dividida, "id#parte". */
  id: string;
  /** Id da transação de origem, igual para todas as partes de uma compra dividida. */
  txId: string;
  date: ISODate;
  /** Positivo para gasto, negativo para estorno. */
  value: Cents;
  category: string;
  /** Chave de agrupamento por estabelecimento ou pessoa. */
  who: string;
  /** Etiquetas livres do usuário ("viagem", "carro"). */
  tags: string[];
}

/** Parte de uma compra dividida: categoria e valor positivo, em centavos. */
export interface SplitPart {
  category: string;
  amount: Cents;
}

export interface SpendOptions {
  /** Divisões por id da transação. As partes somam o valor da compra (validado na gravação). */
  splits?: Record<string, SplitPart[]>;
  /** Etiquetas de cada transação. */
  tagsOf?: (t: Tx) => string[];
}

/**
 * Gasto da transação, já dividido: uma entrada por parte. Estorno de compra dividida abate as partes
 * na mesma proporção, para a categoria de cada uma cair junto.
 */
export function spendEntries(txs: Tx[], whoOf: (t: Tx) => string, opts: SpendOptions = {}): SpendEntry[] {
  const byId = new Map(txs.map((t) => [t.id, t]));
  const splits = opts.splits ?? {};
  const tagsOf = opts.tagsOf ?? (() => []);
  const out: SpendEntry[] = [];
  const abs = (v: Cents) => (v < 0n ? -v : v);
  const push = (t: Tx, base: Tx, value: Cents) => {
    const parts = splits[base.id];
    const total = abs(base.amount);
    if (!parts || parts.length < 2 || total === 0n) {
      out.push({ id: t.id, txId: t.id, date: t.date, value, category: base.categoryId ?? "outros", who: whoOf(base), tags: tagsOf(base) });
      return;
    }
    // Proporcional ao valor de cada parte; o resto do arredondamento vai para a última.
    let left = value;
    parts.forEach((p, i) => {
      const v = i === parts.length - 1 ? left : (value * p.amount) / total;
      left -= v;
      out.push({ id: `${t.id}#${i}`, txId: t.id, date: t.date, value: v, category: p.category, who: whoOf(base), tags: tagsOf(base) });
    });
  };
  for (const t of txs) {
    if (t.removedAt) continue;
    if (t.kind === "expense") push(t, t, abs(t.amount));
    else if (t.kind === "refund") {
      const orig = t.refundOfId ? byId.get(t.refundOfId) : undefined;
      push(t, orig ?? t, -abs(t.amount));
    }
  }
  return out;
}

const sum = (xs: SpendEntry[]) => xs.reduce((s, e) => s + e.value, 0n);
const inMonth = (m: string) => (e: SpendEntry) => monthOf(e.date) === m;

/** Meses "AAAA-MM" de start até end, inclusive. */
export function monthRange(start: string, end: string): string[] {
  const out: string[] = [];
  let [y, m] = start.split("-").map(Number) as [number, number];
  const [ey, em] = end.split("-").map(Number) as [number, number];
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    if (++m > 12) ((m = 1), y++);
  }
  return out;
}

export function previousMonth(m: string): string {
  let [y, mm] = m.split("-").map(Number) as [number, number];
  if (--mm < 1) ((mm = 12), y--);
  return `${y}-${String(mm).padStart(2, "0")}`;
}

export function monthlyTotals(entries: SpendEntry[], months: string[]): { month: string; total: Cents }[] {
  return months.map((month) => ({ month, total: sum(entries.filter(inMonth(month))) }));
}

export interface CategoryRow {
  category: string;
  total: Cents;
  count: number;
  /** Média dos meses de comparação (0 se a categoria não aparece neles). */
  baseline: Cents;
  delta: Cents;
  share: number;
}

/**
 * Gasto por categoria no mês, contra a média dos `baselineMonths` meses anteriores.
 * A média usa todos os meses de comparação, inclusive os que não tiveram gasto na categoria.
 */
export function categoriesForMonth(entries: SpendEntry[], month: string, baselineMonths = 3): CategoryRow[] {
  const prev: string[] = [];
  let m = month;
  for (let i = 0; i < baselineMonths; i++) prev.push((m = previousMonth(m)));
  const cur = entries.filter(inMonth(month));
  const base = entries.filter((e) => prev.includes(monthOf(e.date)));
  const total = sum(cur);
  const cats = new Set([...cur.map((e) => e.category), ...base.map((e) => e.category)]);
  const rows: CategoryRow[] = [];
  for (const c of cats) {
    const mine = cur.filter((e) => e.category === c);
    const t = sum(mine);
    const b = sum(base.filter((e) => e.category === c)) / BigInt(baselineMonths);
    if (t === 0n && b === 0n) continue;
    rows.push({
      category: c,
      total: t,
      count: mine.filter((e) => e.value > 0n).length,
      baseline: b,
      delta: t - b,
      share: total > 0n ? Number((t * 10000n) / total) / 100 : 0,
    });
  }
  return rows.sort((a, b) => (b.total > a.total ? 1 : b.total < a.total ? -1 : a.category.localeCompare(b.category)));
}

export interface WhoRow {
  who: string;
  total: Cents;
  count: number;
  average: Cents;
  last: ISODate;
  category: string;
}

/** Ranking de para quem o dinheiro foi, no intervalo [from, to]. */
export function whoRanking(entries: SpendEntry[], from: ISODate, to: ISODate): WhoRow[] {
  const map = new Map<string, WhoRow>();
  for (const e of entries) {
    if (e.date < from || e.date > to) continue;
    const r = map.get(e.who) ?? { who: e.who, total: 0n, count: 0, average: 0n, last: e.date, category: e.category };
    r.total += e.value;
    if (e.value > 0n) r.count++;
    if (e.date > r.last) r.last = e.date;
    map.set(e.who, r);
  }
  return [...map.values()]
    .filter((r) => r.total > 0n)
    .map((r) => ({ ...r, average: r.count ? r.total / BigInt(r.count) : r.total }))
    .sort((a, b) => (b.total > a.total ? 1 : b.total < a.total ? -1 : a.who.localeCompare(b.who)));
}

/**
 * Média de gasto por dia da semana em [from, to]: soma de cada dia da semana dividida por quantas
 * vezes aquele dia ocorreu no intervalo (dias sem gasto contam como zero). Índice 0 = domingo.
 */
export function weekdayPattern(entries: SpendEntry[], from: ISODate, to: ISODate): Cents[] {
  const totals = Array.from({ length: 7 }, () => 0n);
  const occurrences = Array.from({ length: 7 }, () => 0);
  for (let d = from; d <= to; d = addDays(d, 1)) occurrences[parseDate(d).getUTCDay()]!++;
  for (const e of entries) if (e.date >= from && e.date <= to) totals[parseDate(e.date).getUTCDay()]! += e.value;
  return totals.map((t, i) => (occurrences[i] ? t / BigInt(occurrences[i]!) : 0n));
}

/** Gasto médio por mês em cada parte do mês: dias 1 a 7, 8 a 14, 15 a 21, 22 ao fim. */
export function monthPartPattern(entries: SpendEntry[], months: string[]): Cents[] {
  const parts = [0n, 0n, 0n, 0n];
  for (const e of entries) {
    if (!months.includes(monthOf(e.date))) continue;
    const day = Number(e.date.slice(8, 10));
    parts[day <= 7 ? 0 : day <= 14 ? 1 : day <= 21 ? 2 : 3]! += e.value;
  }
  const n = BigInt(Math.max(1, months.length));
  return parts.map((p) => p / n);
}

export interface MonthToDate {
  /** Gasto do mês corrente até `asOf`. */
  current: Cents;
  /** Gasto do mês anterior até o mesmo dia do mês (limitado ao último dia dele). */
  previousSamePoint: Cents;
  previousFull: Cents;
  /** Dia do mês de `asOf` e quantos dias o mês tem. */
  day: number;
  daysInMonth: number;
  /** Gasto por dia do mês corrente e do anterior, acumulado, para o gráfico. */
  currentCurve: Cents[];
  previousCurve: Cents[];
}

const lastDayOf = (m: string) => {
  const [y, mm] = m.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, mm, 0)).getUTCDate();
};

/** Mês até agora contra o mesmo ponto do mês passado. `asOf` é o último dia com dados. */
export function monthToDate(entries: SpendEntry[], asOf: ISODate): MonthToDate {
  const month = monthOf(asOf);
  const prev = previousMonth(month);
  const day = Number(asOf.slice(8, 10));
  const prevDays = lastDayOf(prev);
  const curve = (m: string, days: number) => {
    const daily = Array.from({ length: days }, () => 0n);
    for (const e of entries) if (monthOf(e.date) === m) daily[Number(e.date.slice(8, 10)) - 1]! += e.value;
    let acc = 0n;
    return daily.map((v) => (acc += v));
  };
  const currentCurve = curve(month, day);
  const previousCurve = curve(prev, prevDays);
  return {
    current: currentCurve.at(-1) ?? 0n,
    previousSamePoint: previousCurve[Math.min(day, prevDays) - 1] ?? 0n,
    previousFull: previousCurve.at(-1) ?? 0n,
    day,
    daysInMonth: lastDayOf(month),
    currentCurve,
    previousCurve,
  };
}

/** Quantos dias o intervalo cobre, inclusive. */
export const spanDays = (from: ISODate, to: ISODate) => diffDays(from, to) + 1;

export interface MonthCash {
  /** Dinheiro em conta corrente e poupança no primeiro dia do mês, antes dos lançamentos dele. Null antes do início dos dados. */
  start: Cents | null;
  /** O mesmo saldo no fim do mês, ou hoje se o mês ainda não acabou. */
  end: Cents;
  /** O que mexeu no caixa dentro do mês, por tipo. Saídas vêm negativas. start + soma = end. */
  flows: { income: Cents; spent: Cents; card: Cents; applied: Cents; redeemed: Cents; other: Cents };
}

/**
 * Saldo de caixa (conta corrente e poupança) no começo e no fim de um mês, reconstruído pelo ledger a
 * partir do saldo de abertura. É o que sobrou dos meses anteriores e continua valendo no mês: o
 * resultado do mês (entrou menos gasto) mexe nele, mas não começa do zero. Compras no cartão só
 * mexem no caixa quando a fatura é paga, por isso início + resultado nem sempre bate com o fim.
 */
export function monthCash(cashAccountIds: Set<string>, opening: Record<string, Cents>, openingDate: ISODate, txs: Tx[], month: string, asOf: ISODate): MonthCash {
  const first = `${month}-01` as ISODate;
  const nextFirst = addDays(`${month}-28` as ISODate, 4).slice(0, 7) + "-01";
  const endExclusive = nextFirst <= asOf ? nextFirst : addDays(asOf, 1);
  let base = 0n;
  for (const [id, v] of Object.entries(opening)) if (cashAccountIds.has(id)) base += v;
  let start = base;
  let end = base;
  const flows = { income: 0n, spent: 0n, card: 0n, applied: 0n, redeemed: 0n, other: 0n };
  for (const t of txs) {
    if (t.removedAt || !cashAccountIds.has(t.accountId) || t.date < openingDate) continue;
    if (t.date < first) start += t.amount;
    if (t.date < endExclusive) end += t.amount;
    if (t.date < first || t.date >= endExclusive) continue;
    if (t.kind === "income") flows.income += t.amount;
    else if (t.kind === "expense" || t.kind === "refund") flows.spent += t.amount;
    else if (t.kind === "card_payment") flows.card += t.amount;
    else if (t.kind === "investment_move") flows[t.amount < 0n ? "applied" : "redeemed"] += t.amount;
    else flows.other += t.amount;
  }
  return { start: first < openingDate ? null : start, end, flows };
}

export interface TagRow {
  tag: string;
  total: Cents;
  count: number;
  /** Categorias dentro da etiqueta, da maior para a menor. */
  categories: { category: string; total: Cents }[];
}

/** Gasto por etiqueta no período (inclusive). Uma compra com duas etiquetas conta nas duas. */
export function tagTotals(entries: SpendEntry[], from: ISODate, to: ISODate): TagRow[] {
  const rows = new Map<string, { total: Cents; ids: Set<string>; cats: Map<string, Cents> }>();
  for (const e of entries) {
    if (e.date < from || e.date > to) continue;
    for (const tag of e.tags) {
      const r = rows.get(tag) ?? { total: 0n, ids: new Set<string>(), cats: new Map<string, Cents>() };
      r.total += e.value;
      if (e.value > 0n) r.ids.add(e.txId);
      r.cats.set(e.category, (r.cats.get(e.category) ?? 0n) + e.value);
      rows.set(tag, r);
    }
  }
  return [...rows]
    .map(([tag, r]) => ({
      tag,
      total: r.total,
      count: r.ids.size,
      categories: [...r.cats].map(([category, total]) => ({ category, total })).sort((a, b) => (b.total > a.total ? 1 : -1)),
    }))
    .sort((a, b) => (b.total > a.total ? 1 : b.total < a.total ? -1 : 0));
}
