import { applyKindRules, SETTING_KIND_RULES, type KindRule } from "../ledger/userKinds.js";
/**
 * Sincronização diária com o MeuPluggy.
 *
 * Tudo é lido da API antes de qualquer escrita; a gravação acontece numa única transação. Uma
 * falha no meio da leitura de um item descarta só aquele item, e nada dele é marcado como removido.
 */
import { abs, centsFromNumber, type Cents } from "../domain/money.js";
import { addDays, toLocalDate, type ISODate } from "../domain/dates.js";
import type { Account, CardBill, Tx } from "../domain/types.js";
import type { Db } from "../db/db.js";
import * as repo from "../db/repo.js";
import { SETTING_CONSENT } from "../data/health.js";
import { supersededConnections } from "../data/supersede.js";
import { reconcile } from "../ledger/reconcile.js";
import { saveItemInvestments } from "../ledger/investmentsStore.js";
import { incomeEventsFrom, saveIncome, SETTING_INCOME_CHECKED, type IncomeEvent } from "../ledger/income.js";
import type { Investment } from "../engines/investments.js";
import { mergeSync, type SyncWindow } from "./sync.js";
import { normalizeAccount, normalizeBalance, normalizeBill, normalizeInvestment, normalizeTransaction, pluggyDate, type PluggyClient, type PluggyAccount, type PluggyItem } from "./pluggy.js";

export interface SyncOptions {
  db: Db;
  client: PluggyClient;
  itemIds: string[];
  now?: Date;
  /** Quantos dias ler na primeira vez. */
  firstRunDays?: number;
  /** Quantos dias reler antes da última transação conhecida, para pegar lançamentos tardios e remoções. */
  overlapDays?: number;
  /** Transação PENDING pode reaparecer como POSTED com outro ID; por isso fica de fora por padrão. */
  includePending?: boolean;
  /** Relê firstRunDays de todas as contas, ignorando a última data conhecida. */
  full?: boolean;
}

export interface ItemReport {
  itemId: string;
  institution: string;
  status: string;
  ok: boolean;
  error?: string;
  accounts: number;
  transactionsRead: number;
  skippedPending: number;
  skippedFuture: number;
  investments: number;
  mirrored?: number;
}

export interface SyncReport {
  startedAt: string;
  today: ISODate;
  items: ItemReport[];
  inserted: number;
  updated: number;
  markedRemoved: number;
  restored: number;
  ambiguities: number;
  warnings: string[];
  /** Conferência da premissa sobre o saldo do cartão: dívida informada x faturas e ciclo aberto. */
  cards: { accountId: string; name: string; bankDebt: Cents; openBills: Cents; billsKnown: number }[];
}

interface Fetched {
  item: PluggyItem;
  accounts: { acc: Account; ext: string; balance: Cents; creditClose: ISODate | null; creditDue: ISODate | null; creditLimit: Cents | null }[];
  txs: Tx[];
  raw: Map<string, unknown>;
  bills: CardBill[];
  windows: SyncWindow[];
  invBalance: Cents | null;
  invCount: number;
  investments: Investment[] | null;
  /** Proventos lidos agora (null quando não foi dia de ler). */
  income: IncomeEvent[] | null;
  report: ItemReport;
}

/** Aviso de renovação 30 dias antes e instrução clara quando a autorização expira. */
export function consentWarnings(item: PluggyItem, institution: string, now: Date): string[] {
  const renew = "Renove em dashboard.pluggy.ai: Applications, sua aplicação, Demo, Connect Account, MeuPluggy. Depois confira se o itemId mudou.";
  if (item.error?.code === "USER_AUTHORIZATION_EXPIRED") return [`${institution}: a autorização do MeuPluggy expirou e as leituras voltam vazias. ${renew}`];
  if (item.consentExpiresAt) {
    const days = Math.floor((new Date(item.consentExpiresAt).getTime() - now.getTime()) / 86_400_000);
    if (days <= 30) return [`${institution}: a autorização do MeuPluggy expira em ${Math.max(0, days)} dia(s). ${renew}`];
  }
  return [];
}

export const MEU_PLUGGY_CONNECTOR_ID = 200;

const ACCOUNT_PREFERENCE: Record<string, number> = { checking: 0, savings: 1, credit_card: 2, investment: 3 };

/**
 * Lançamentos espelhados entre contas do mesmo banco. Visto na Sicredi pelo MeuPluggy: a poupança
 * (saldo zero) repete, no mesmo segundo, débitos que são da conta corrente. A chave exige horário
 * real (não meia-noite UTC), mesmo valor com o mesmo sinal e a mesma descrição; uma transferência
 * entre as duas contas tem sinais opostos e não é tocada. Fica a cópia da conta preferida
 * (corrente, depois poupança, depois cartão).
 */
export function dropMirroredTxs(txs: Tx[], raw: Map<string, unknown>, types: Map<string, string>): { kept: Tx[]; dropped: Tx[] } {
  const keyOf = (t: Tx) => {
    const r = raw.get(t.id) as { date?: string } | undefined;
    const instant = r?.date ?? "";
    if (!instant || /T00:00:00(\.000)?Z$/.test(instant)) return null;
    return `${instant}|${t.amount}|${t.description.trim().toLowerCase()}`;
  };
  const groups = new Map<string, Tx[]>();
  for (const t of txs) {
    const k = keyOf(t);
    if (k) (groups.get(k) ?? groups.set(k, []).get(k)!).push(t);
  }
  const drop = new Set<string>();
  for (const g of groups.values()) {
    if (new Set(g.map((t) => t.accountId)).size < 2) continue;
    const rank = (t: Tx) => ACCOUNT_PREFERENCE[types.get(t.accountId) ?? ""] ?? 9;
    const best = [...g].sort((a, b) => rank(a) - rank(b))[0]!;
    for (const t of g) if (t.accountId !== best.accountId) drop.add(t.id);
  }
  return { kept: txs.filter((t) => !drop.has(t.id)), dropped: txs.filter((t) => drop.has(t.id)) };
}

/**
 * Nome do banco. Itens do MeuPluggy trazem o conector "MeuPluggy" em todos; o banco aparece no
 * nome das contas ("Sicredi", "Nu Pagamentos S.A. - Instituição de Pagamento").
 */
export function institutionName(item: PluggyItem, accounts: PluggyAccount[]): string {
  if (item.connector?.id !== MEU_PLUGGY_CONNECTOR_ID) return item.connector?.name ?? item.id;
  const bank = accounts.find((a) => a.type === "BANK") ?? accounts[0];
  if (!bank) return item.connector.name;
  return bank.name.split(" - ")[0]!.replace(/\s+S\.?\s?A\.?$/i, "").trim() || item.connector.name;
}

export async function runSync(o: SyncOptions): Promise<SyncReport> {
  const now = o.now ?? new Date();
  const startedAt = now.toISOString();
  const today = toLocalDate(now);
  const firstRunDays = o.firstRunDays ?? 365;
  const overlapDays = o.overlapDays ?? 45;
  const warnings: string[] = [];

  const existing = await repo.loadTxs(o.db);
  const incomeChecked = { ...((await repo.getSetting<Record<string, string>>(o.db, SETTING_INCOME_CHECKED)) ?? {}) };
  const lastDateByAccount = new Map<string, ISODate>();
  for (const t of existing) if (!lastDateByAccount.has(t.accountId) || t.date > lastDateByAccount.get(t.accountId)!) lastDateByAccount.set(t.accountId, t.date);

  // 1. Leitura de tudo, item por item, sem gravar nada.
  const fetched: Fetched[] = [];
  const reports: ItemReport[] = [];
  for (const itemId of o.itemIds) {
    const report: ItemReport = { itemId, institution: "?", status: "?", ok: false, accounts: 0, transactionsRead: 0, skippedPending: 0, skippedFuture: 0, investments: 0, mirrored: 0 };
    reports.push(report);
    try {
      const item = await o.client.item(itemId);
      const pluggyAccounts = await o.client.accounts(itemId);
      report.institution = institutionName(item, pluggyAccounts);
      report.status = item.status;
      const healthy = item.status === "UPDATED";
      warnings.push(...consentWarnings(item, report.institution, now));
      if (!healthy) warnings.push(`${report.institution}: conexão em ${item.status}${item.error ? ` (${item.error.code})` : ""}. Dados lidos, mas nenhuma transação será marcada como removida.`);

      const f: Fetched = { item, accounts: [], txs: [], raw: new Map(), bills: [], windows: [], invBalance: null, invCount: 0, investments: null, income: null, report };
      for (const pa of pluggyAccounts) {
        const acc = normalizeAccount(pa);
        f.accounts.push({
          acc,
          ext: pa.id,
          balance: normalizeBalance(pa),
          creditClose: pa.creditData?.balanceCloseDate ? pluggyDate(pa.creditData.balanceCloseDate) : null,
          creditDue: pa.creditData?.balanceDueDate ? pluggyDate(pa.creditData.balanceDueDate) : null,
          creditLimit: pa.creditData?.creditLimit != null ? centsFromNumber(pa.creditData.creditLimit) : null,
        });
        const last = lastDateByAccount.get(acc.id);
        // Completo: relê o ano inteiro de todas as contas juntas (corrige o que já foi gravado, como
        // cópias entre contas que só aparecem quando as duas são lidas no mesmo lote).
        const from = last && !o.full ? addDays(last, -overlapDays) : addDays(today, -firstRunDays);
        const list = await o.client.transactions(pa.id, from, today);
        report.transactionsRead += list.length;
        let kept = 0;
        for (const pt of list) {
          if (pt.status === "PENDING" && !o.includePending) {
            report.skippedPending++;
            continue;
          }
          const t = normalizeTransaction(pt, acc.id);
          if (t.date > today) {
            report.skippedFuture++;
            continue;
          }
          f.txs.push(t);
          f.raw.set(t.id, pt);
          kept++;
        }
        const knownInWindow = existing.filter((t) => t.accountId === acc.id && !t.removedAt && t.date >= from).length;
        if (!healthy) {
          // sem janela: nada será marcado como removido
        } else if (kept === 0 && knownInWindow >= 3) {
          warnings.push(`${report.institution} / ${acc.name}: a leitura voltou vazia, mas havia ${knownInWindow} lançamentos no período. Remoções ignoradas por segurança.`);
        } else {
          f.windows.push({ accountId: acc.id, from, to: today });
        }
        if (acc.type === "credit_card") f.bills.push(...(await o.client.bills(pa.id)).map((b) => normalizeBill(b, acc.id)));
      }

      const mirrors = dropMirroredTxs(f.txs, f.raw, new Map(f.accounts.map((a) => [a.acc.id, a.acc.type])));
      if (mirrors.dropped.length) {
        f.txs = mirrors.kept;
        for (const t of mirrors.dropped) f.raw.delete(t.id);
        report.mirrored = mirrors.dropped.length;
        warnings.push(`${report.institution}: ${mirrors.dropped.length} lançamento(s) repetido(s) em outra conta do mesmo banco, no mesmo segundo, foram ignorados (ex.: ${mirrors.dropped[0]!.description} em ${mirrors.dropped[0]!.date}).`);
      }

      let invOk = true;
      const inv = await o.client.investments(itemId).catch((e: Error) => {
        warnings.push(`${report.institution}: investimentos indisponíveis (${e.message}).`);
        invOk = false;
        return [];
      });
      const active = inv.filter((i) => i.status !== "TOTAL_WITHDRAWAL");
      // Lista vazia por falha não apaga a carteira gravada; vazia de verdade, sim.
      if (invOk) f.investments = active.map((i) => normalizeInvestment(i, report.institution));
      f.invCount = active.length;
      report.investments = active.length;
      if (active.length) f.invBalance = active.reduce((s, i) => s + centsFromNumber(i.balance), 0n);

      // Proventos: uma leitura por dia por banco (uma chamada por aplicação). Falha aqui não
      // derruba o sync; só fica para a próxima.
      if (invOk && f.investments?.length && incomeChecked[itemId] !== today) {
        const events: IncomeEvent[] = [];
        let failed = 0;
        for (const i of f.investments) {
          try {
            events.push(...incomeEventsFrom(i, await o.client.investmentTransactions(i.id)));
          } catch {
            failed++;
          }
        }
        if (failed) warnings.push(`${report.institution}: proventos de ${failed} aplicação(ões) não foram lidos; tenta de novo no próximo sync.`);
        else f.income = events;
        if (!failed) incomeChecked[itemId] = today;
        else if (events.length) f.income = events;
      }

      report.accounts = f.accounts.length;
      report.ok = true;
      fetched.push(f);
    } catch (e) {
      report.error = (e as Error).message;
      warnings.push(`${itemId}: leitura falhou (${report.error}). Nada deste item foi gravado.`);
    }
  }

  // 2. Gravação atômica.
  const result = await o.db.transaction(async (db) => {
    for (const f of fetched) {
      // Pelo MeuPluggy todo item tem o mesmo conector (200): a instituição é o banco de cada item.
      const viaMeuPluggy = f.item.connector?.id === MEU_PLUGGY_CONNECTOR_ID;
      const instId = viaMeuPluggy ? `mp:${f.item.id}` : `pc:${f.item.connector?.id ?? f.item.id}`;
      await repo.upsertInstitution(db, instId, f.report.institution, f.item.connector?.imageUrl ?? null);
      await repo.upsertConnection(db, {
        id: f.item.id,
        institutionId: instId,
        status: f.item.status,
        executionStatus: f.item.executionStatus ?? null,
        providerUpdatedAt: f.item.lastUpdatedAt,
        lastError: f.item.error ? `${f.item.error.code}: ${f.item.error.message}` : null,
        lastSyncAt: startedAt,
      });
      for (const a of f.accounts) {
        await repo.upsertAccount(db, { ...a.acc, connectionId: f.item.id, externalId: a.ext, creditCloseDate: a.creditClose, creditDueDate: a.creditDue, creditLimit: a.creditLimit });
        await repo.upsertSnapshot(db, a.acc.id, today, a.balance);
      }
      if (f.invBalance !== null) {
        const invId = `inv:${f.item.id}`;
        await repo.upsertAccount(db, { id: invId, type: "investment", name: `Investimentos ${f.item.connector?.name ?? ""}`.trim(), connectionId: f.item.id, externalId: invId });
        await repo.upsertSnapshot(db, invId, today, f.invBalance);
      }
      if (f.investments) await saveItemInvestments(db, f.item.id, f.investments, today);
      if (f.income) await saveIncome(db, f.income);
    }

    await repo.setSetting(db, SETTING_INCOME_CHECKED, incomeChecked);

    // Validade da autorização de cada item, para a tela Saúde dos dados e o alerta de renovação.
    if (fetched.length) {
      const consent = { ...((await repo.getSetting<Record<string, string | null>>(db, SETTING_CONSENT)) ?? {}) };
      for (const f of fetched) consent[f.item.id] = f.item.consentExpiresAt ?? null;
      await repo.setSetting(db, SETTING_CONSENT, consent);
    }

    // Banco reconectado: a conta de investimentos do item antigo ficaria somando o saldo velho.
    // Também sai na hora a conexão que não está mais na lista de itens, de um banco lido agora.
    const conns = await repo.loadConnections(db);
    const readNow = new Set(conns.filter((c) => fetched.some((f) => f.item.id === c.id)).map((c) => c.institutionName));
    const retired = conns.filter((c) => !o.itemIds.includes(c.id) && readNow.has(c.institutionName)).map((c) => c.id);
    const old = new Set([...supersededConnections(conns), ...retired]);
    if (old.size) {
      await repo.dropSupersededInvestmentAccounts(db, [...old]);
      // Contas lidas pelo item novo já passaram para ele (upsertAccount); a conexão vazia sai.
      await repo.dropEmptyConnections(db, retired);
    }

    const knownBills = new Map((await repo.loadBills(db)).map((b) => [b.id, b]));
    for (const f of fetched) for (const b of f.bills) knownBills.set(b.id, { ...knownBills.get(b.id), ...b });
    const bills = [...knownBills.values()];
    const billIds = new Set(bills.map((b) => b.id));

    const incoming = fetched.flatMap((f) => f.txs).map((t) => (t.billId && !billIds.has(t.billId) ? { ...t, billId: null } : t));
    const merged = mergeSync(existing, incoming, fetched.flatMap((f) => f.windows), startedAt, (t) => t.id);
    // billId vem da origem; a reconciliação não deve apagá-lo.
    const sourceBill = new Map(merged.txs.map((t) => [t.id, t.billId ?? null]));
    const accounts = await repo.loadAccounts(db);
    const rules = (await repo.getSetting<KindRule[]>(db, SETTING_KIND_RULES)) ?? [];
    const rec = reconcile(accounts, applyKindRules(merged.txs, rules), bills);
    const finalTxs = rec.txs.map((t) => ({ ...t, billId: t.billId ?? sourceBill.get(t.id) ?? null }));

    await repo.saveBills(db, rec.bills);
    await repo.saveTxs(db, finalTxs, new Map(fetched.flatMap((f) => [...f.raw])));

    const balances = await repo.loadLatestBalances(db);
    const cards = accounts
      .filter((a) => a.type === "credit_card")
      .map((a) => {
        const open = rec.bills.filter((b) => b.accountId === a.id && !b.paidAt && b.dueDate >= today);
        return {
          accountId: a.id,
          name: a.name,
          bankDebt: abs(balances.get(a.id)?.balance ?? 0n),
          openBills: open.reduce((s, b) => s + (b.outstanding ?? b.total), 0n),
          billsKnown: rec.bills.filter((b) => b.accountId === a.id).length,
        };
      });
    return { merged, rec, cards };
  });

  const report: SyncReport = {
    startedAt,
    today,
    items: reports,
    inserted: result.merged.inserted,
    updated: result.merged.updated,
    markedRemoved: result.merged.markedRemoved,
    restored: result.merged.restored,
    ambiguities: result.rec.ambiguities.length,
    warnings,
    cards: result.cards,
  };
  await repo.recordSyncRun(o.db, startedAt, reports.every((r) => r.ok), report);
  return report;
}
