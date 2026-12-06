/**
 * Pipeline completo, do ledger bruto aos números da tela. É o mesmo caminho que o job diário vai
 * seguir com dados reais: reconciliar, medir, detectar recorrências, montar a projeção.
 */
import type { DataHealth } from "../data/health.js";
import type { IncomeEvent } from "../ledger/income.js";
import type { PushInfo } from "../notify/store.js";
import { shortAccountName } from "../ledger/describe.js";
import { guessCategory } from "../ledger/categories.js";
import { dailyAllowance, variableSpentOn, type DailyAllowance } from "../engines/daily.js";
import { abs, formatBRL, type Cents } from "../domain/money.js";
import { displayName } from "../ledger/names.js";
import { addDays, eachDay, monthOf, type ISODate } from "../domain/dates.js";
import type { Tx } from "../domain/types.js";
import { reconcile, type Ambiguity } from "../ledger/reconcile.js";
import { monthTotals, netWorth, type MonthTotals, type NetWorth } from "../ledger/metrics.js";
import { coveredByFixed, expandFixedIncomes, type FixedIncome, type OneOffIncome } from "../engines/fixedIncome.js";
import { activeRecurrences, cashRecurrences, detectRecurrences, expandRecurrences, merchantKey, type Recurrence } from "../engines/recurrence.js";
import { buildProjectionInput, type BuiltInput } from "../engines/inputs.js";
import { backtestVariable, livreParaDecidir, project, type ForecastCheck, type Projection, type ScheduledItem, type Scenario } from "../engines/projection.js";
import type { Account, CardBill } from "../domain/types.js";
import type { CardCycle } from "../engines/inputs.js";
import type { SplitPart } from "../engines/analysis.js";
import type { Investment } from "../engines/investments.js";
import { manualTotals, receivableScheduled, settleReceivables, type ManualItem, type Receivable } from "../ledger/manual.js";
import { billTimeline, goalScheduled, subscriptions, type BillTimeline, type Budget, type Goal, type Subscription } from "../engines/plans.js";

/** Tudo que o pipeline precisa, venha da demo ou do banco sincronizado com o MeuPluggy. */
export interface LedgerData {
  today: ISODate;
  /** Última leitura do provedor; null se nunca sincronizou. */
  lastSyncAt: string | null;
  /** Último dia coberto pelos dados. O histórico de gasto variável termina nele. */
  dataAsOf: ISODate;
  accounts: Account[];
  institutions: { id: string; name: string; accountIds: string[] }[];
  /** Saldo de cada conta antes do primeiro lançamento conhecido, para reconstruir a curva. */
  opening: Record<string, Cents>;
  openingDate: ISODate;
  txs: Tx[];
  bills: CardBill[];
  cards: CardCycle[];
  futureInstallments: ScheduledItem[];
  reserve: Cents;
  monthlyNetIncome: Cents | null;
  /** Chaves de recorrências de receita confirmadas pelo usuário. */
  confirmedRecurrenceKeys: string[];
  /** Receitas fixas informadas pelo usuário (npm run config -- salario). */
  fixedIncomes: FixedIncome[];
  /** Gastos pontuais: contam no mês, ficam fora da estimativa de gasto variável. */
  oneOffTxIds: string[];
  /** Transações com categoria escolhida pelo usuário (na própria transação ou por regra). */
  categoryManualIds?: string[];
  /** Nomes dados pelo usuário, por merchantKey. */
  names?: Record<string, string>;
  /** Nome fantasia por CNPJ, das consultas já feitas. */
  cnpjNames?: Record<string, string>;
  /** Divisões, etiquetas, limites e metas do usuário (ver ledger/plansStore.ts). */
  splits?: Record<string, SplitPart[]>;
  tags?: Record<string, string[]>;
  tagRules?: Record<string, string[]>;
  budgets?: Budget[];
  goals?: Goal[];
  /** Aplicações lidas no último sync de cada banco e o total da carteira em cada dia lido. */
  investments?: Investment[];
  investmentHistory?: { date: ISODate; total: Cents }[];
  /** Proventos lidos dos movimentos das aplicações. */
  income?: IncomeEvent[];
  /** Bens e dívidas fora do Open Finance, informados à mão. */
  manual?: ManualItem[];
  /** Contas a receber registradas por você. */
  receivables?: Receivable[];
  /** Receitas avulsas (npm run config -- avulsa). */
  oneOffIncomes: OneOffIncome[];
  /** Notificações no celular: chave pública, aparelhos inscritos e preferências. */
  push?: PushInfo;
  /** Estado dos bancos e dos syncs (tela Saúde dos dados). */
  health?: DataHealth;
  warnings: string[];
}

export interface Dashboard {
  data: LedgerData;
  txs: Tx[];
  ambiguities: Ambiguity[];
  balances: Record<string, Cents>;
  worth: NetWorth;
  worthSeries: { date: ISODate; net: Cents }[];
  months: MonthTotals[];
  recurrences: Recurrence[];
  confirmedRecurrences: Set<string>;
  built: BuiltInput;
  livre: Projection;
  daily: DailyAllowance;
  /** Nome curto de cada conta para a tela ("Sicredi conta", "Cartão Sicredi", "Nubank"). */
  accountNames: Record<string, string>;
  scenarios: Record<Scenario, Projection>;
  /** Quanto a previsão de gasto variável errou no passado (null sem histórico suficiente). */
  forecastCheck: ForecastCheck | null;
  /** Contas a receber com a baixa automática aplicada. */
  receivables: Receivable[];
  upcoming: ScheduledItem[];
  lowest15: { date: ISODate; balance: Cents };
  topMerchants: { label: string; total: Cents; count: number }[];
  pending: { id: string; title: string; detail: string }[];
  /** Despesas recorrentes, ativas e paradas, com aumento de preço. */
  subscriptions: Subscription[];
  /** Próximas faturas de cada cartão. */
  billTimelines: BillTimeline[];
}

export const LIVRE_HORIZON = 30;
export const PROJECTION_HORIZON = 90;

export function buildDashboard(data: LedgerData): Dashboard {
  const r = reconcile(data.accounts, data.txs, data.bills);
  // Sem categoria gravada (demonstração): palavras do texto.
  const txs = r.txs.map((t) => (t.categoryId ? t : { ...t, categoryId: guessCategory(t.description) }));

  const balances: Record<string, Cents> = { ...data.opening };
  for (const t of txs) if (!t.removedAt) balances[t.accountId] = (balances[t.accountId] ?? 0n) + t.amount;
  const balanceInputs = data.accounts.map((a) => ({ accountId: a.id, balance: balances[a.id] ?? 0n }));
  const manual = data.manual ?? [];
  const worth = netWorth(
    data.accounts,
    balanceInputs,
    manual.filter((m) => m.side === "asset").map((m) => ({ name: m.name, value: m.current })),
    manual.filter((m) => m.side === "liability").map((m) => ({ name: m.name, value: m.current })),
  );
  // Lançamentos manuais não têm histórico: entram com o valor de hoje em toda a curva, para não
  // aparecer um salto no dia em que foram anotados.
  const manualNet = manualTotals(manual).net;
  const receivables = settleReceivables(data.receivables ?? [], txs, data.accounts);

  // Curva de patrimônio líquido: saldo de cada conta reconstruído dia a dia pelo ledger.
  const byDay = new Map<ISODate, Cents>();
  for (const t of txs) if (!t.removedAt) byDay.set(t.date, (byDay.get(t.date) ?? 0n) + t.amount);
  let running = Object.values(data.opening).reduce((s, v) => s + v, 0n) + manualNet;
  const worthSeries = eachDay(data.openingDate, addDays(data.today, -1)).map((date) => {
    running += byDay.get(date) ?? 0n;
    return { date, net: running };
  });

  const monthKeys = [...new Set(txs.map((t) => monthOf(t.date)))].sort();
  const months = monthKeys.map((m) => monthTotals(txs, m));

  const detected = cashRecurrences(detectRecurrences(txs), data.accounts);
  // As que pararam saem da projeção e também do histórico variável: não vão se repetir.
  const recurrences = activeRecurrences(detected, data.today).filter((r) => !(r.kind === "income" && coveredByFixed(data.fixedIncomes, r.label)));
  const confirmedRecurrences = new Set(data.confirmedRecurrenceKeys);
  const recurringTxIds = new Set([...detected.flatMap((x) => x.txIds), ...data.oneOffTxIds]);
  const cardIds = new Set(data.accounts.filter((a) => a.type === "credit_card").map((a) => a.id));
  const onCard = new Set(recurrences.filter((x) => cardIds.has(x.accountId)).map((x) => x.key));
  const scheduled = [
    ...expandRecurrences(recurrences, data.today, addDays(data.today, PROJECTION_HORIZON), confirmedRecurrences).map((s) =>
      [...onCard].some((k) => s.id.startsWith(`rec:${k}:`)) ? { ...s, label: `${s.label} (cartão)` } : s,
    ),
    ...expandFixedIncomes(data.fixedIncomes, txs, data.today, addDays(data.today, PROJECTION_HORIZON), data.oneOffIncomes),
    // Contribuições das metas: o Livre já desconta o que você combinou de guardar.
    ...goalScheduled(data.goals ?? [], data.today, addDays(data.today, PROJECTION_HORIZON)),
    ...receivableScheduled(receivables, data.today, addDays(data.today, PROJECTION_HORIZON)),
  ];

  const built = buildProjectionInput({
    today: data.today,
    accounts: data.accounts,
    txs,
    balances: balanceInputs,
    bills: r.bills,
    cards: data.cards,
    futureInstallments: data.futureInstallments,
    scheduled,
    recurringTxIds,
    reserve: data.reserve,
    horizonDays: PROJECTION_HORIZON,
    historyEnd: data.dataAsOf,
  });

  const livre = livreParaDecidir({ ...built.input, horizonDays: LIVRE_HORIZON });
  const daily = dailyAllowance({
    input: built.input,
    historyStart: built.historyStart,
    spentToday: variableSpentOn(txs, data.today, recurringTxIds),
    horizonDays: LIVRE_HORIZON,
  });
  const scenarios = {
    conservative: project(built.input, "conservative"),
    realistic: project(built.input, "realistic"),
    optimistic: project(built.input, "optimistic"),
  };

  const until15 = addDays(data.today, 15);
  const upcoming = built.input.scheduled
    .filter((s) => s.date >= data.today && s.date <= until15 && (s.certain || s.amount < 0n))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.amount < b.amount ? -1 : 1));
  const lowest15 = livre.days.filter((d) => d.date <= until15).reduce((m, d) => (d.balance < m.balance ? d : m), livre.days[0]!);

  const lastFullMonth = monthKeys.at(-2) ?? monthKeys.at(-1)!;
  const agg = new Map<string, { label: string; total: Cents; count: number }>();
  for (const t of txs) {
    if (t.removedAt || monthOf(t.date) !== lastFullMonth) continue;
    if (t.kind !== "expense" && t.kind !== "refund") continue;
    const k = merchantKey(t.refundOfId ? (txs.find((o) => o.id === t.refundOfId) ?? t) : t);
    const e = agg.get(k) ?? { label: t.description.replace(/^ESTORNO /, ""), total: 0n, count: 0 };
    e.total += t.kind === "expense" ? abs(t.amount) : -t.amount;
    if (t.kind === "expense") e.count++;
    agg.set(k, e);
  }
  const topMerchants = [...agg.values()]
    .filter((x) => x.total > 0n)
    .sort((a, b) => (b.total > a.total ? 1 : -1))
    .slice(0, 8);

  const pending: Dashboard["pending"] = [];
  // Par ambíguo: diz o valor, o dia e de que conta saiu ou entrou cada lançamento.
  const accName = (id: string) =>
    shortAccountName(
      data.accounts.find((a) => a.id === id)!,
      data.institutions.find((i) => i.accountIds.includes(id)),
      data.accounts,
    );
  const byIdAll = new Map(txs.map((t) => [t.id, t]));
  const ambs = r.ambiguities
    .map((a) => a.txIds.map((id) => byIdAll.get(id)).filter((t): t is Tx => !!t))
    .filter((list) => list.length > 0)
    .sort((a, b) => b[0]!.date.localeCompare(a[0]!.date));
  ambs.forEach((list, i) => {
    const first = list[0]!;
    const [, mm, dd] = first.date.split("-");
    const out = list.filter((t) => t.amount < 0n).map((t) => `${displayName(t, data.names, data.cnpjNames)} (${accName(t.accountId)})`);
    const inn = list.filter((t) => t.amount > 0n).map((t) => accName(t.accountId));
    pending.push({
      id: `amb${i}`,
      title: `${formatBRL(abs(first.amount))} em ${Number(dd)}/${mm}: qual Pix foi para você mesmo?`,
      detail:
        `${out.length > 1 ? `Saídas: ${out.join(", ")}` : `Saída: ${out.join("")}`}. ` +
        `${inn.length ? `Entrada em ${[...new Set(inn)].join(", ")}. ` : ""}` +
        "Marque como Transferência a que foi para a sua outra conta; a outra continua como gasto.",
    });
  });
  for (const rec of recurrences) {
    if (rec.kind === "income" && !confirmedRecurrences.has(rec.key)) {
      pending.push({
        id: `rec-${rec.key}`,
        title: `Receita recorrente: ${rec.label}`,
        detail: "Confirme se é certa. Enquanto não confirmar, fica fora do Livre e do cenário conservador.",
      });
    }
  }

  return {
    data,
    txs,
    ambiguities: r.ambiguities,
    balances,
    worth,
    worthSeries,
    receivables,
    months,
    recurrences,
    confirmedRecurrences,
    built,
    livre,
    daily,
    accountNames: Object.fromEntries(
      data.accounts.map((a) => [
        a.id,
        shortAccountName(
          a,
          data.institutions.find((i) => i.accountIds.includes(a.id)),
          data.accounts,
        ),
      ]),
    ),
    scenarios,
    forecastCheck: backtestVariable(built.input.longHistory ?? built.input.variableHistory, PROJECTION_HORIZON),
    upcoming,
    lowest15: { date: lowest15.date, balance: lowest15.balance },
    topMerchants,
    pending,
    subscriptions: subscriptions(detected, txs, data.today),
    billTimelines: data.accounts
      .filter((a) => a.type === "credit_card")
      .map((a) =>
        billTimeline(
          a.id,
          data.bills,
          data.cards.find((c) => c.accountId === a.id),
          data.futureInstallments,
          data.today,
        ),
      ),
  };
}
