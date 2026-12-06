import { addDays, diffDays } from "../domain/dates.js";
import type { ISODate } from "../domain/dates.js";
import { splitEvenly, type Cents } from "../domain/money.js";
import { mean, percentile } from "./stats.js";

export type Scenario = "conservative" | "realistic" | "optimistic";

/** Percentil do gasto variável por cenário. Faixas reais do histórico, não percentuais arbitrários. */
export const SCENARIO_PERCENTILE: Record<Scenario, number> = {
  conservative: 0.9,
  realistic: 0.5,
  optimistic: 0.25,
};

/** Percentil usado na métrica Livre para decidir. */
export const LIVRE_PERCENTILE = 0.8;

/** Histórico mínimo em dias para qualquer previsão de gasto variável. Abaixo disso o motor recusa. */
export const MIN_HISTORY_DAYS = 14;

export interface ScheduledItem {
  id: string;
  date: ISODate;
  /** Com sinal: saída negativa, entrada positiva. */
  amount: Cents;
  label: string;
  /** Receita incerta (ex.: freelance) é excluída do cenário conservador e do Livre. */
  certain: boolean;
  /** Conta de origem, quando se aplica (ex.: parcela de um cartão específico). */
  accountId?: string;
}

export interface ProjectionInput {
  /** Dia de referência. O saldo é o da última leitura; itens com data de hoje em diante ainda não estão nele. */
  today: ISODate;
  /** Saldo líquido em contas correntes e poupança. Cartão não entra: a fatura é obrigação agendada. */
  liquidBalance: Cents;
  /** Valor que o app nunca considera disponível. */
  reserve: Cents;
  scheduled: ScheduledItem[];
  /** Gasto variável por dia (valores positivos), um item por dia, do mais antigo ao mais recente, sem recorrências. */
  variableHistory: Cents[];
  /** Histórico mais longo, do mesmo jeito, só para a sazonalidade. Sem ele, usa variableHistory. */
  longHistory?: Cents[];
  horizonDays: number;
}

export interface ProjectionDay {
  date: ISODate;
  balance: Cents;
  scheduledNet: Cents;
  variable: Cents;
}

export interface Projection {
  scenario: Scenario | "livre";
  percentile: number;
  horizonDays: number;
  days: ProjectionDay[];
  lowest: { date: ISODate; balance: Cents };
  obligations: Cents;
  confirmedIncome: Cents;
  variableTotal: Cents;
  /** rolling: percentil de somas de janelas do histórico. mean_fallback: média, histórico curto demais para percentil. */
  variableMethod: "rolling" | "mean_fallback";
  reserve: Cents;
  /** Menor saldo projetado menos a reserva. Negativo indica reserva violada. */
  free: Cents;
  /** Fator de sazonalidade aplicado ao gasto variável (1 = nenhum); null sem um ano de histórico. */
  seasonal: number | null;
}

/** Um ano: o mesmo período do ano passado precisa existir. */
export const SEASONAL_MIN_DAYS = 365;
/**
 * Histórico exigido: um ano e um mês. O mês a mais garante que o período do ano passado não é o
 * começo dos dados, que costuma vir incompleto.
 */
export const SEASONAL_REQUIRED_DAYS = 395;

/**
 * Sazonalidade: quanto o mesmo período do ano passado gastou por dia contra a média diária dos
 * últimos 365 dias. Dezembro com presentes, janeiro com IPVA e material escolar. Só sobe a
 * previsão, até 1,5: um período barato no ano passado não basta para prometer folga de caixa, e a
 * conferência no histórico mostrou a previsão mais vezes abaixo do real do que acima.
 * null com menos de SEASONAL_REQUIRED_DAYS de histórico.
 */
export function seasonalFactor(history: Cents[], horizonDays: number): number | null {
  if (history.length < SEASONAL_REQUIRED_DAYS) return null;
  const year = history.slice(-SEASONAL_MIN_DAYS);
  const base = Number(year.reduce((a, b) => a + b, 0n)) / SEASONAL_MIN_DAYS;
  if (base <= 0) return null;
  const start = history.length - SEASONAL_MIN_DAYS;
  const window = history.slice(start, start + horizonDays);
  const same = Number(window.reduce((a, b) => a + b, 0n)) / window.length;
  return Math.min(1.5, Math.max(1, same / base));
}

export interface ForecastCheck {
  /** Períodos passados conferidos (um a cada 7 dias). */
  samples: number;
  /** Quantos ficaram entre o otimista (P25) e o conservador (P90). */
  inBand: number;
  /** Realizado dividido pela previsão realista: 10% dos períodos abaixo de low, 10% acima de high. */
  low: number;
  high: number;
}

/**
 * Margem de erro medida, não suposta: refaz a previsão em datas passadas, só com o que se sabia
 * até ali, e compara com o gasto variável que aconteceu nos dias seguintes. null sem histórico
 * para ao menos 4 conferências.
 */
export function backtestVariable(history: Cents[], horizonDays: number, window = 180): ForecastCheck | null {
  const ratios: number[] = [];
  let inBand = 0;
  const first = Math.max(MIN_HISTORY_DAYS, horizonDays + 14);
  for (let cut = first; cut + horizonDays <= history.length; cut += 7) {
    const past = history.slice(Math.max(0, cut - window), cut);
    const actual = history.slice(cut, cut + horizonDays).reduce((a, b) => a + b, 0n);
    const mid = forecastVariable(past, horizonDays, SCENARIO_PERCENTILE.realistic).total;
    const lo = forecastVariable(past, horizonDays, SCENARIO_PERCENTILE.optimistic).total;
    const hi = forecastVariable(past, horizonDays, SCENARIO_PERCENTILE.conservative).total;
    if (actual >= lo && actual <= hi) inBand++;
    if (mid > 0n) ratios.push(Number(actual) / Number(mid));
  }
  if (ratios.length < 4) return null;
  ratios.sort((a, b) => a - b);
  const q = (p: number) => ratios[Math.min(ratios.length - 1, Math.floor(p * (ratios.length - 1) + 0.5))]!;
  return { samples: ratios.length, inBand, low: q(0.1), high: q(0.9) };
}

/**
 * Previsão do gasto variável para o horizonte inteiro. Usa o percentil das somas de janelas
 * móveis de mesmo tamanho do horizonte (e não o percentil diário multiplicado pelo horizonte,
 * que superestima porque dias ruins não se repetem todos os dias). Com histórico curto demais
 * para ter distribuição de janelas, usa a média e sinaliza.
 */
export function forecastVariable(history: Cents[], horizonDays: number, p: number): { total: Cents; method: "rolling" | "mean_fallback" } {
  if (history.length < MIN_HISTORY_DAYS) {
    throw new Error(`Histórico insuficiente: ${history.length} dias; mínimo ${MIN_HISTORY_DAYS}`);
  }
  const MIN_WINDOWS = 15;
  const windows = history.length - horizonDays + 1;
  if (windows >= MIN_WINDOWS) {
    const sums: Cents[] = [];
    let cur = history.slice(0, horizonDays).reduce((a, b) => a + b, 0n);
    sums.push(cur);
    for (let i = horizonDays; i < history.length; i++) {
      cur += history[i]! - history[i - horizonDays]!;
      sums.push(cur);
    }
    return { total: percentile(sums, p), method: "rolling" };
  }
  return { total: mean(history) * BigInt(horizonDays), method: "mean_fallback" };
}

function run(input: ProjectionInput, label: Projection["scenario"], p: number, includeUncertainIncome: boolean): Projection {
  if (input.horizonDays < 1) throw new Error("horizonDays deve ser >= 1");
  const end = addDays(input.today, input.horizonDays);
  const items = input.scheduled.filter(
    (s) => s.date >= input.today && s.date <= end && (includeUncertainIncome || s.certain || s.amount < 0n),
  );
  const base = forecastVariable(input.variableHistory, input.horizonDays, p);
  const seasonal = seasonalFactor(input.longHistory ?? input.variableHistory, input.horizonDays);
  const method = base.method;
  const variableTotal = seasonal === null ? base.total : (base.total * BigInt(Math.round(seasonal * 1000))) / 1000n;
  const perDay = splitEvenly(variableTotal, input.horizonDays);

  const days: ProjectionDay[] = [];
  let balance = input.liquidBalance;
  let obligations = 0n;
  let confirmedIncome = 0n;
  for (const s of items) {
    if (s.amount < 0n) obligations += -s.amount;
    else if (s.certain) confirmedIncome += s.amount;
  }

  for (let d = 0; d <= input.horizonDays; d++) {
    const date = addDays(input.today, d);
    let scheduledNet = 0n;
    for (const s of items) if (s.date === date) scheduledNet += s.amount;
    const variable = d === 0 ? 0n : perDay[d - 1]!;
    balance += scheduledNet - variable;
    days.push({ date, balance, scheduledNet, variable });
  }

  let lowest = days[0]!;
  for (const day of days) if (day.balance < lowest.balance) lowest = day;
  return {
    scenario: label,
    percentile: p,
    horizonDays: input.horizonDays,
    days,
    lowest: { date: lowest.date, balance: lowest.balance },
    obligations,
    confirmedIncome,
    variableTotal,
    variableMethod: method,
    reserve: input.reserve,
    free: lowest.balance - input.reserve,
    seasonal,
  };
}

/** Projeção de caixa por cenário. Conservador exclui receitas incertas. */
export function project(input: ProjectionInput, scenario: Scenario): Projection {
  return run(input, scenario, SCENARIO_PERCENTILE[scenario], scenario !== "conservative");
}

/**
 * Livre para decidir: quanto pode ser gasto hoje sem que o menor saldo do horizonte caia abaixo da reserva.
 * É o menor ponto da projeção menos a reserva, com gasto variável no P80 e só receitas certas.
 * Sem receita no horizonte, equivale a: saldo − reserva − obrigações − gasto variável.
 */
export function livreParaDecidir(input: ProjectionInput): Projection {
  return run(input, "livre", LIVRE_PERCENTILE, false);
}

export function daysUntilLowest(p: Projection): number {
  return diffDays(p.days[0]!.date, p.lowest.date);
}
