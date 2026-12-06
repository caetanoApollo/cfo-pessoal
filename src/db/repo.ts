import type { Cents } from "../domain/money.js";
import type { ISODate } from "../domain/dates.js";
import type { Account, AccountType, CardBill, Tx, TxKind } from "../domain/types.js";
import { big, dateStr, type Db } from "./core.js";

export interface StoredAccount extends Account {
  connectionId: string | null;
  creditCloseDate: ISODate | null;
  creditDueDate: ISODate | null;
}

export interface ConnectionRow {
  id: string;
  institutionId: string;
  institutionName: string;
  status: string;
  executionStatus: string | null;
  providerUpdatedAt: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
}

export async function upsertInstitution(db: Db, id: string, name: string, logoUrl: string | null) {
  await db.query(
    `INSERT INTO institution (id, name, logo_url) VALUES ($1,$2,$3)
     ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, logo_url = EXCLUDED.logo_url`,
    [id, name, logoUrl],
  );
}

export async function upsertConnection(
  db: Db,
  c: { id: string; institutionId: string; status: string; executionStatus: string | null; providerUpdatedAt: string | null; lastError: string | null; lastSyncAt: string },
) {
  await db.query(
    `INSERT INTO connection (id, institution_id, pluggy_item_id, status, execution_status, provider_updated_at, last_sync_at, last_error)
     VALUES ($1,$2,$1,$3,$4,$5,$6,$7)
     ON CONFLICT (id) DO UPDATE SET institution_id = EXCLUDED.institution_id, status = EXCLUDED.status,
       execution_status = EXCLUDED.execution_status, provider_updated_at = EXCLUDED.provider_updated_at,
       last_sync_at = EXCLUDED.last_sync_at, last_error = EXCLUDED.last_error`,
    [c.id, c.institutionId, c.status, c.executionStatus, c.providerUpdatedAt, c.lastSyncAt, c.lastError],
  );
}

export async function upsertAccount(
  db: Db,
  a: Account & { connectionId: string; externalId: string; creditCloseDate?: ISODate | null; creditDueDate?: ISODate | null; creditLimit?: Cents | null },
) {
  await db.query(
    `INSERT INTO account (id, connection_id, type, name, external_id, credit_close_date, credit_due_date, credit_limit_cents)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (id) DO UPDATE SET connection_id = EXCLUDED.connection_id, type = EXCLUDED.type, name = EXCLUDED.name,
       credit_close_date = EXCLUDED.credit_close_date, credit_due_date = EXCLUDED.credit_due_date,
       credit_limit_cents = EXCLUDED.credit_limit_cents`,
    [a.id, a.connectionId, a.type, a.name, a.externalId, a.creditCloseDate ?? null, a.creditDueDate ?? null, a.creditLimit?.toString() ?? null],
  );
}

export async function upsertSnapshot(db: Db, accountId: string, day: ISODate, balance: Cents) {
  await db.query(
    `INSERT INTO balance_snapshot (account_id, day, balance_cents) VALUES ($1,$2,$3)
     ON CONFLICT (account_id, day) DO UPDATE SET balance_cents = EXCLUDED.balance_cents`,
    [accountId, day, balance.toString()],
  );
}

export async function loadAccounts(db: Db): Promise<StoredAccount[]> {
  const { rows } = await db.query<Record<string, unknown>>("SELECT * FROM account ORDER BY id");
  return rows.map((r) => ({
    id: String(r.id),
    type: r.type as AccountType,
    name: String(r.name),
    connectionId: (r.connection_id as string) ?? null,
    creditCloseDate: dateStr(r.credit_close_date),
    creditDueDate: dateStr(r.credit_due_date),
  }));
}

export async function loadConnections(db: Db): Promise<ConnectionRow[]> {
  const { rows } = await db.query<Record<string, unknown>>(
    "SELECT c.*, i.name AS institution_name FROM connection c JOIN institution i ON i.id = c.institution_id ORDER BY i.name",
  );
  const ts = (v: unknown) => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));
  return rows.map((r) => ({
    id: String(r.id),
    institutionId: String(r.institution_id),
    institutionName: String(r.institution_name),
    status: String(r.status),
    executionStatus: (r.execution_status as string) ?? null,
    providerUpdatedAt: ts(r.provider_updated_at),
    lastSyncAt: ts(r.last_sync_at),
    lastError: (r.last_error as string) ?? null,
  }));
}

export async function loadLatestBalances(db: Db): Promise<Map<string, { day: ISODate; balance: Cents }>> {
  const { rows } = await db.query<Record<string, unknown>>("SELECT account_id, day, balance_cents FROM v_latest_balance");
  return new Map(rows.map((r) => [String(r.account_id), { day: dateStr(r.day)!, balance: big(r.balance_cents) }]));
}

/** Código de categoria que a Pluggy mandou em cada transação, lido do dado bruto guardado. */
export async function loadSourceCategories(db: Db): Promise<Map<string, string | null>> {
  const { rows } = await db.query<{ id: string; c: string | null }>("SELECT id, raw->>'categoryId' AS c FROM ledger_transaction");
  return new Map(rows.map((r) => [r.id, r.c]));
}

export async function loadTxs(db: Db): Promise<Tx[]> {
  const { rows } = await db.query<Record<string, unknown>>("SELECT * FROM ledger_transaction ORDER BY date, id");
  const ts = (v: unknown) => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));
  return rows.map((r) => ({
    id: String(r.id),
    accountId: String(r.account_id),
    externalId: String(r.external_id),
    date: dateStr(r.date)!,
    competence: dateStr(r.competence) ?? undefined,
    amount: big(r.amount_cents),
    description: String(r.raw_description),
    kind: r.kind as TxKind,
    kindLocked: Boolean(r.kind_locked),
    transferGroupId: (r.transfer_group_id as string) ?? null,
    billId: (r.bill_id as string) ?? null,
    refundOfId: (r.refund_of_id as string) ?? null,
    merchantId: (r.merchant_id as string) ?? null,
    merchantName: ((r.raw as { merchant?: { name?: unknown } } | null)?.merchant?.name as string | undefined) || null,
    merchantCnpj: ((r.raw as { merchant?: { cnpj?: unknown } } | null)?.merchant?.cnpj as string | undefined) || null,
    categoryId: (r.category_id as string) ?? null,
    installmentNumber: (r.installment_number as number) ?? null,
    installmentTotal: (r.installment_total as number) ?? null,
    removedAt: ts(r.removed_at),
  }));
}

/**
 * Grava o ledger. Categoria, merchant e kind fixado pelo usuário nunca são sobrescritos aqui;
 * o dado bruto só é trocado quando a leitura trouxe um novo.
 */
export async function saveTxs(db: Db, txs: Tx[], raw: Map<string, unknown> = new Map()) {
  for (const t of txs) {
    await db.query(
      `INSERT INTO ledger_transaction (id, account_id, external_id, date, competence, amount_cents, raw_description, kind,
         transfer_group_id, bill_id, refund_of_id, installment_number, installment_total, removed_at, raw, kind_locked)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       ON CONFLICT (id) DO UPDATE SET date = EXCLUDED.date, amount_cents = EXCLUDED.amount_cents,
         raw_description = EXCLUDED.raw_description,
         kind = CASE WHEN ledger_transaction.kind_locked THEN ledger_transaction.kind ELSE EXCLUDED.kind END,
         kind_locked = ledger_transaction.kind_locked OR EXCLUDED.kind_locked,
         transfer_group_id = EXCLUDED.transfer_group_id, bill_id = EXCLUDED.bill_id, refund_of_id = EXCLUDED.refund_of_id,
         installment_number = EXCLUDED.installment_number, installment_total = EXCLUDED.installment_total,
         removed_at = EXCLUDED.removed_at, raw = COALESCE(EXCLUDED.raw, ledger_transaction.raw)`,
      [
        t.id, t.accountId, t.externalId, t.date, t.competence ?? null, t.amount.toString(), t.description, t.kind,
        t.transferGroupId ?? null, t.billId ?? null, t.refundOfId ?? null, t.installmentNumber ?? null, t.installmentTotal ?? null,
        t.removedAt ?? null, raw.has(t.id) ? JSON.stringify(raw.get(t.id)) : null, Boolean(t.kindLocked),
      ],
    );
  }
}

export async function loadBills(db: Db): Promise<CardBill[]> {
  const { rows } = await db.query<Record<string, unknown>>("SELECT * FROM card_bill ORDER BY due_date");
  return rows.map((r) => ({
    id: String(r.id),
    accountId: String(r.account_id),
    closingDate: dateStr(r.closing_date),
    dueDate: dateStr(r.due_date)!,
    total: big(r.total_cents),
    paidAt: dateStr(r.paid_at),
    outstanding: r.outstanding_cents === null || r.outstanding_cents === undefined ? null : big(r.outstanding_cents),
    paymentTransactionId: (r.payment_transaction_id as string) ?? null,
  }));
}

export async function saveBills(db: Db, bills: CardBill[]) {
  for (const b of bills) {
    await db.query(
      `INSERT INTO card_bill (id, account_id, closing_date, due_date, total_cents, paid_at, outstanding_cents, payment_transaction_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (id) DO UPDATE SET closing_date = EXCLUDED.closing_date, due_date = EXCLUDED.due_date,
         total_cents = EXCLUDED.total_cents, paid_at = EXCLUDED.paid_at, outstanding_cents = EXCLUDED.outstanding_cents,
         payment_transaction_id = EXCLUDED.payment_transaction_id`,
      [b.id, b.accountId, b.closingDate, b.dueDate, b.total.toString(), b.paidAt ?? null, b.outstanding?.toString() ?? null, b.paymentTransactionId ?? null],
    );
  }
}

export async function getSetting<T>(db: Db, key: string): Promise<T | null> {
  const { rows } = await db.query<{ value: unknown }>("SELECT value FROM app_setting WHERE key = $1", [key]);
  if (!rows[0]) return null;
  const v = rows[0].value;
  return (typeof v === "string" ? JSON.parse(v) : v) as T;
}

export async function setSetting(db: Db, key: string, value: unknown) {
  await db.query(
    "INSERT INTO app_setting (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    [key, JSON.stringify(value)],
  );
}

export async function recordSyncRun(db: Db, startedAt: string, ok: boolean, report: unknown, keep = 200) {
  await db.query("INSERT INTO sync_run (started_at, finished_at, ok, report) VALUES ($1, now(), $2, $3)", [
    startedAt,
    ok,
    JSON.stringify(report, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
  ]);
  // Um sync por hora: guarda pouco mais de uma semana, o cofre não cresce sem fim.
  await db.query("DELETE FROM sync_run WHERE id NOT IN (SELECT id FROM sync_run ORDER BY started_at DESC LIMIT $1)", [keep]);
}

/**
 * Apaga a conta sintética de investimentos (inv:) das conexões substituídas, com os saldos dela,
 * quando nada mais aponta para ela. As outras contas da conexão antiga ficam: o item novo continua
 * lendo as mesmas contas.
 */
export async function dropSupersededInvestmentAccounts(db: Db, connectionIds: string[]): Promise<number> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT a.id FROM account a WHERE a.connection_id = ANY($1::text[]) AND a.id LIKE 'inv:%'
       AND NOT EXISTS (SELECT 1 FROM ledger_transaction t WHERE t.account_id = a.id)
       AND NOT EXISTS (SELECT 1 FROM card_bill b WHERE b.account_id = a.id)
       AND NOT EXISTS (SELECT 1 FROM investment_operation o WHERE o.account_id = a.id)
       AND NOT EXISTS (SELECT 1 FROM goal g WHERE g.account_id = a.id)`,
    [connectionIds],
  );
  for (const { id } of rows) {
    await db.query("DELETE FROM balance_snapshot WHERE account_id = $1", [id]);
    await db.query("DELETE FROM account WHERE id = $1", [id]);
  }
  return rows.length;
}

/** Apaga conexões sem contas, e a instituição delas quando fica sem conexão. */
export async function dropEmptyConnections(db: Db, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const { rows } = await db.query<{ id: string; inst: string }>(
    "SELECT c.id, c.institution_id AS inst FROM connection c WHERE c.id = ANY($1::text[]) AND NOT EXISTS (SELECT 1 FROM account a WHERE a.connection_id = c.id)",
    [ids],
  );
  for (const r of rows) {
    await db.query("DELETE FROM connection WHERE id = $1", [r.id]);
    await db.query("DELETE FROM institution i WHERE i.id = $1 AND NOT EXISTS (SELECT 1 FROM connection c WHERE c.institution_id = i.id)", [r.inst]);
  }
}
