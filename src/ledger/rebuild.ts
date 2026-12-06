/** Mudança de tipo pelo usuário: grava a escolha e reconcilia o ledger inteiro de novo. */
import type { Db } from "../db/db.js";
import * as repo from "../db/repo.js";
import type { TxKind } from "../domain/types.js";
import { reconcile } from "./reconcile.js";
import { cleanUserName, nameKey, SETTING_NAME_RULES, type NameRule } from "./names.js";
import { isCategory, SETTING_CATEGORY_RULES, SETTING_CATEGORY_TX, type CategoryRule } from "./categories.js";
import { applyKindRules, ruleKey, SETTING_KIND_RULES, SETTING_ONE_OFF_TX, USER_KINDS, withUserKind, type KindRule } from "./userKinds.js";

export interface ReclassifyRequest {
  txId: string;
  /** null volta ao automático. */
  kind: TxKind | null;
  /** "one": só esta transação. "same": todas do mesmo destinatário e sentido, inclusive as futuras. */
  scope: "one" | "same";
}

export async function reclassify(db: Db, req: ReclassifyRequest): Promise<{ changed: number; ambiguities: number }> {
  if (req.kind !== null && !USER_KINDS.includes(req.kind)) throw Object.assign(new Error(`Tipo inválido: ${req.kind}`), { status: 400 });
  return db.transaction(async (tx) => {
    const txs = await repo.loadTxs(tx);
    const target = txs.find((t) => t.id === req.txId);
    if (!target) throw Object.assign(new Error("Transação não encontrada"), { status: 404 });
    const key = ruleKey(target);
    const affected = req.scope === "same" ? txs.filter((t) => !t.removedAt && ruleKey(t) === key) : [target];

    let rules = ((await repo.getSetting<KindRule[]>(tx, SETTING_KIND_RULES)) ?? []).filter((r) => r.key !== key);
    if (req.scope === "same" && req.kind) rules = [...rules, { key, kind: req.kind, label: target.description }];
    await repo.setSetting(tx, SETTING_KIND_RULES, rules);

    const ids = new Set(affected.map((t) => t.id));
    // Destrava no banco os afetados; quem recebe tipo volta travado pelo saveTxs abaixo.
    for (const id of ids) await tx.query("UPDATE ledger_transaction SET kind_locked = false WHERE id = $1", [id]);
    const edited = txs.map((t) => (!ids.has(t.id) ? t : req.kind ? withUserKind(t, req.kind) : { ...t, kindLocked: false }));

    const [accounts, bills] = await Promise.all([repo.loadAccounts(tx), repo.loadBills(tx)]);
    const sourceBill = new Map(edited.map((t) => [t.id, t.billId ?? null]));
    const rec = reconcile(accounts, applyKindRules(edited, rules), bills);
    await repo.saveBills(tx, rec.bills);
    await repo.saveTxs(
      tx,
      rec.txs.map((t) => ({ ...t, billId: t.billId ?? sourceBill.get(t.id) ?? null })),
    );
    return { changed: ids.size, ambiguities: rec.ambiguities.length };
  });
}

/** Marca ou desmarca um gasto como pontual. Só despesa faz sentido aqui. */
export async function setOneOff(db: Db, txId: string, oneOff: boolean): Promise<string[]> {
  const t = (await repo.loadTxs(db)).find((x) => x.id === txId);
  if (!t) throw Object.assign(new Error("Transação não encontrada"), { status: 404 });
  if (oneOff && t.kind !== "expense") throw Object.assign(new Error("Só uma despesa pode ser marcada como gasto pontual"), { status: 400 });
  const cur = new Set((await repo.getSetting<string[]>(db, SETTING_ONE_OFF_TX)) ?? []);
  if (oneOff) cur.add(txId);
  else cur.delete(txId);
  await repo.setSetting(db, SETTING_ONE_OFF_TX, [...cur]);
  return [...cur];
}

export interface CategoryRequest {
  txId: string;
  /** null volta à categoria automática. */
  category: string | null;
  scope: "one" | "same";
}

/**
 * Corrige a categoria. "one" grava só nesta transação; "same" cria regra para o mesmo
 * destinatário e sentido, que vale também para as próximas. Não mexe no tipo nem reconcilia:
 * categoria não muda nenhuma soma de saldo.
 */
export async function setCategory(db: Db, req: CategoryRequest): Promise<{ changed: number }> {
  if (req.category !== null && !isCategory(req.category)) throw Object.assign(new Error(`Categoria inválida: ${req.category}`), { status: 400 });
  return db.transaction(async (tx) => {
    const txs = await repo.loadTxs(tx);
    const target = txs.find((t) => t.id === req.txId);
    if (!target) throw Object.assign(new Error("Transação não encontrada"), { status: 404 });
    const key = ruleKey(target);
    const perTx = { ...((await repo.getSetting<Record<string, string>>(tx, SETTING_CATEGORY_TX)) ?? {}) };
    let rules = (await repo.getSetting<CategoryRule[]>(tx, SETTING_CATEGORY_RULES)) ?? [];
    let changed = 1;
    if (req.scope === "same") {
      rules = rules.filter((r) => r.key !== key);
      if (req.category) rules.push({ key, category: req.category, label: target.description });
      // A regra nova vale para todas: tira as correções individuais do mesmo destinatário.
      const same = txs.filter((t) => ruleKey(t) === key);
      for (const t of same) delete perTx[t.id];
      changed = same.length;
    } else if (req.category) perTx[target.id] = req.category;
    else delete perTx[target.id];
    await repo.setSetting(tx, SETTING_CATEGORY_RULES, rules);
    await repo.setSetting(tx, SETTING_CATEGORY_TX, perTx);
    return { changed };
  });
}

/** Nome do lugar: vale para todas as transações dele, também as próximas. null volta ao automático. */
export async function setName(db: Db, req: { txId: string; name: string | null }): Promise<{ changed: number }> {
  const name = req.name === null ? null : cleanUserName(req.name);
  return db.transaction(async (tx) => {
    const txs = await repo.loadTxs(tx);
    const target = txs.find((t) => t.id === req.txId);
    if (!target) throw Object.assign(new Error("Transação não encontrada"), { status: 404 });
    const key = nameKey(target);
    let rules = ((await repo.getSetting<NameRule[]>(tx, SETTING_NAME_RULES)) ?? []).filter((r) => r.key !== key);
    if (name) rules = [...rules, { key, name, label: target.description }];
    await repo.setSetting(tx, SETTING_NAME_RULES, rules);
    return { changed: txs.filter((t) => nameKey(t) === key).length };
  });
}
