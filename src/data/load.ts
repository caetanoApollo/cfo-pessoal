import { SETTING_ONE_OFF_TX } from "../ledger/userKinds.js";
import { ruleKey } from "../ledger/userKinds.js";
import { SETTING_CNPJ_NAMES } from "../ingest/cnpj.js";
import { fantasiaNames, type CnpjInfo } from "../ledger/cnpj.js";
import { loadPlans } from "../ledger/plansStore.js";
import { SETTING_NAME_RULES, type NameRule } from "../ledger/names.js";
import { assignCategories, SETTING_CATEGORY_RULES, SETTING_CATEGORY_TX, type CategoryRule } from "../ledger/categories.js";
import type { FixedIncome, OneOffIncome } from "../engines/fixedIncome.js";
import type { Cents } from "../domain/money.js";
import { toLocalDate, type ISODate } from "../domain/dates.js";
import type { Db } from "../db/db.js";
import { supersededConnections } from "./supersede.js";
export { supersededConnections };
import { loadHealth } from "./health.js";
import { pushInfo } from "../notify/store.js";
import * as repo from "../db/repo.js";
import { analyzeCard } from "../engines/card.js";
import type { LedgerData } from "../demo/pipeline.js";
import { loadInvestmentHistory, loadInvestments } from "../ledger/investmentsStore.js";
import { loadIncome } from "../ledger/income.js";
import { loadManual, loadReceivables } from "../ledger/manual.js";

export const SETTING_RESERVE = "reserve_cents";
export const SETTING_CONFIRMED = "confirmed_recurrences";
export const SETTING_INCOME = "monthly_net_income_cents";
export const SETTING_FIXED_INCOMES = "fixed_incomes";
export const SETTING_ONE_OFF_INCOMES = "one_off_incomes";
/** O blueprint pede alerta se passar 48 h sem leitura nova. */
export const STALE_AFTER_MS = 48 * 3600 * 1000;
const minDate = (a: ISODate, b: ISODate) => (a < b ? a : b);

/**
 * Monta o LedgerData a partir do banco. O saldo de abertura de cada conta é derivado de trás para
 * frente (saldo atual menos a soma do ledger), para que a soma do ledger reproduza o saldo do banco.
 */
export async function loadLedgerData(db: Db, now: Date = new Date()): Promise<LedgerData> {
  const today = toLocalDate(now);
  const warnings: string[] = [];
  const [allAccounts, rawTxs, bills, balances, allConnections, sourceCats] = await Promise.all([
    repo.loadAccounts(db),
    repo.loadTxs(db),
    repo.loadBills(db),
    repo.loadLatestBalances(db),
    repo.loadConnections(db),
    repo.loadSourceCategories(db),
  ]);
  // Banco reconectado no MeuPluggy vira um item novo; o antigo para de ser lido. A conta sintética de
  // investimentos é por item, então a antiga ficaria somando o saldo velho ao patrimônio.
  const old = supersededConnections(allConnections);
  const connections = allConnections.filter((c) => !old.has(c.id));
  // Contas da conexão antiga que o item novo continua lendo passam para a conexão nova.
  const successor = new Map(
    allConnections.filter((c) => old.has(c.id)).map((c) => [c.id, connections.find((n) => n.institutionName === c.institutionName)?.id ?? c.id]),
  );
  const accounts = allAccounts
    .filter((a) => !(a.id.startsWith("inv:") && old.has(a.connectionId ?? "")))
    .map((a) => (a.connectionId && successor.has(a.connectionId) ? { ...a, connectionId: successor.get(a.connectionId)! } : a));
  const categoryRules = (await repo.getSetting<CategoryRule[]>(db, SETTING_CATEGORY_RULES)) ?? [];
  const categoryTx = (await repo.getSetting<Record<string, string>>(db, SETTING_CATEGORY_TX)) ?? {};
  const txs = assignCategories(rawTxs, sourceCats, categoryRules, categoryTx);
  // Quais têm categoria escolhida pelo usuário: a tela oferece "voltar ao automático" só nelas.
  const ruleKeys = new Set(categoryRules.map((r) => r.key));
  const plans = await loadPlans(db, txs);
  const investments = await loadInvestments(db);
  const income = await loadIncome(db);
  const investmentHistory = await loadInvestmentHistory(db);
  const nameRules = (await repo.getSetting<NameRule[]>(db, SETTING_NAME_RULES)) ?? [];
  const names = Object.fromEntries(nameRules.map((r) => [r.key, r.name]));
  const cnpjNames = fantasiaNames((await repo.getSetting<Record<string, CnpjInfo>>(db, SETTING_CNPJ_NAMES)) ?? {});
  const categoryManualIds = rawTxs.filter((t) => categoryTx[t.id] || ruleKeys.has(ruleKey(t))).map((t) => t.id);

  const opening: Record<string, Cents> = {};
  for (const a of accounts) {
    const sum = txs.filter((t) => t.accountId === a.id && !t.removedAt).reduce((s, t) => s + t.amount, 0n);
    const bal = balances.get(a.id);
    if (!bal) warnings.push(`Conta ${a.name} sem saldo lido.`);
    opening[a.id] = (bal?.balance ?? sum) - sum;
  }
  const openingDate: ISODate = txs.reduce<ISODate>((m, t) => (t.date < m ? t.date : m), today);

  const cards = [];
  const futureInstallments = [];
  for (const a of accounts.filter((x) => x.type === "credit_card")) {
    const debt = balances.get(a.id)?.balance;
    const c = analyzeCard(a.id, txs, bills, today, a.creditDueDate, debt != null ? (debt < 0n ? -debt : 0n) : null);
    cards.push(c.cycle);
    futureInstallments.push(...c.futureInstallments);
    warnings.push(...c.warnings.map((w) => w.split(a.id).join(a.name)));
  }

  const institutions = new Map<string, { id: string; name: string; accountIds: string[] }>();
  for (const c of connections) {
    const inst = institutions.get(c.institutionId) ?? { id: c.institutionId, name: c.institutionName, accountIds: [] };
    inst.accountIds.push(...accounts.filter((a) => a.connectionId === c.id).map((a) => a.id));
    institutions.set(c.institutionId, inst);
    if (c.status !== "UPDATED") warnings.push(`${c.institutionName}: conexão em ${c.status}${c.lastError ? ` (${c.lastError})` : ""}.`);
  }
  // A conexão mais atrasada define até quando os números são confiáveis.
  const lastSyncAt =
    connections
      .map((c) => c.providerUpdatedAt ?? c.lastSyncAt)
      .filter((x): x is string => Boolean(x))
      .sort()
      .at(0) ?? null;
  const dataAsOf = lastSyncAt ? minDate(toLocalDate(lastSyncAt), today) : txs.reduce<ISODate>((m, t) => (t.date > m ? t.date : m), openingDate);
  if (lastSyncAt && now.getTime() - new Date(lastSyncAt).getTime() > STALE_AFTER_MS) {
    warnings.unshift(
      `Dados desatualizados: a última leitura do banco foi em ${toLocalDate(lastSyncAt)}. Toque no botão de atualizar no topo (ou rode npm run sync); se persistir, reconecte o banco em meu.pluggy.ai.`,
    );
  }

  const perConnection = new Map<string, number>();
  for (const a of accounts) if (a.connectionId) perConnection.set(a.connectionId, (perConnection.get(a.connectionId) ?? 0) + 1);
  const health = await loadHealth(db, connections, perConnection, now);

  const reserveStr = await repo.getSetting<string>(db, SETTING_RESERVE);
  if (reserveStr === null) warnings.push("Reserva mínima não definida; usando R$ 0. Defina em Planejar, Reserva mínima.");
  const incomeStr = await repo.getSetting<string>(db, SETTING_INCOME);

  return {
    today,
    lastSyncAt,
    dataAsOf,
    accounts,
    institutions: [...institutions.values()],
    opening,
    openingDate,
    txs,
    bills,
    cards,
    futureInstallments,
    reserve: reserveStr ? BigInt(reserveStr) : 0n,
    monthlyNetIncome: incomeStr ? BigInt(incomeStr) : null,
    confirmedRecurrenceKeys: (await repo.getSetting<string[]>(db, SETTING_CONFIRMED)) ?? [],
    oneOffTxIds: (await repo.getSetting<string[]>(db, SETTING_ONE_OFF_TX)) ?? [],
    categoryManualIds,
    names,
    cnpjNames,
    ...plans,
    investments,
    income,
    manual: await loadManual(db, today),
    receivables: await loadReceivables(db),
    investmentHistory,
    fixedIncomes: ((await repo.getSetting<(Omit<FixedIncome, "amount"> & { amount: string })[]>(db, SETTING_FIXED_INCOMES)) ?? []).map((f) => ({
      ...f,
      amount: BigInt(f.amount),
    })),
    oneOffIncomes: ((await repo.getSetting<(Omit<OneOffIncome, "amount"> & { amount: string })[]>(db, SETTING_ONE_OFF_INCOMES)) ?? []).map((f) => ({
      ...f,
      amount: BigInt(f.amount),
    })),
    push: await pushInfo(db),
    health,
    warnings,
  };
}

