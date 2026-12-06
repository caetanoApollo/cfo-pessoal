/**
 * Gravação do que o usuário planeja e anota: divisão de compra, etiquetas, limites por categoria e
 * metas. Tudo em app_setting, como as regras de categoria. Valores em centavos viajam como texto no
 * JSON (bigint não cabe em JSON). Nada aqui muda o ledger: só a leitura dele.
 */
import type { Db } from "../db/db.js";
import * as repo from "../db/repo.js";
import type { ISODate } from "../domain/dates.js";
import type { Tx } from "../domain/types.js";
import type { SplitPart } from "../engines/analysis.js";
import type { Budget, Goal } from "../engines/plans.js";
import { isCategory } from "./categories.js";
import { nameKey } from "./names.js";

export const SETTING_SPLITS = "tx_splits";
export const SETTING_TAGS = "tx_tags";
export const SETTING_TAG_RULES = "tag_rules";
export const SETTING_BUDGETS = "category_budgets";
export const SETTING_GOALS = "goals";

type Stored<T> = { [K in keyof T]: T[K] extends bigint ? string : T[K] };
export interface TagRule {
  /** nameKey do lugar: as compras de lá, inclusive as próximas, ganham estas etiquetas. */
  key: string;
  tags: string[];
  label: string;
}

const bad = (message: string) => Object.assign(new Error(message), { status: 400 });
const MAX_TAGS = 8;

/** "Viagem  SP " vira "viagem sp": etiqueta curta, minúscula, sem espaços repetidos. */
export function cleanTag(s: string): string {
  return s
    .replace(/[\u0000-\u001f\u007f#,]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, 30);
}

async function findTx(db: Db, txId: string): Promise<{ target: Tx; txs: Tx[] }> {
  const txs = await repo.loadTxs(db);
  const target = txs.find((t) => t.id === txId);
  if (!target) throw Object.assign(new Error("Transação não encontrada"), { status: 404 });
  return { target, txs };
}

/* ---------- leitura, para o load ---------- */

export interface PlansData {
  splits: Record<string, SplitPart[]>;
  /** Etiquetas efetivas de cada transação: as dela mais as da regra do lugar. */
  tags: Record<string, string[]>;
  /** Etiquetas que vêm de regra do lugar, por nameKey, para a tela mostrar a origem. */
  tagRules: Record<string, string[]>;
  budgets: Budget[];
  goals: Goal[];
}

export async function loadPlans(db: Db, txs: Tx[]): Promise<PlansData> {
  const rawSplits = (await repo.getSetting<Record<string, Stored<SplitPart>[]>>(db, SETTING_SPLITS)) ?? {};
  const perTx = (await repo.getSetting<Record<string, string[]>>(db, SETTING_TAGS)) ?? {};
  const rules = (await repo.getSetting<TagRule[]>(db, SETTING_TAG_RULES)) ?? [];
  const budgets = (await repo.getSetting<Stored<Budget>[]>(db, SETTING_BUDGETS)) ?? [];
  const goals = (await repo.getSetting<Stored<Goal>[]>(db, SETTING_GOALS)) ?? [];
  const byRule = new Map(rules.map((r) => [r.key, r.tags]));
  const tags: Record<string, string[]> = {};
  for (const t of txs) {
    const set = [...new Set([...(perTx[t.id] ?? []), ...(byRule.get(nameKey(t)) ?? [])])];
    if (set.length) tags[t.id] = set;
  }
  return {
    splits: Object.fromEntries(Object.entries(rawSplits).map(([id, parts]) => [id, parts.map((p) => ({ category: p.category, amount: BigInt(p.amount) }))])),
    tags,
    tagRules: Object.fromEntries(rules.map((r) => [r.key, r.tags])),
    budgets: budgets.map((b) => ({ ...b, limit: BigInt(b.limit) })),
    goals: goals.map((g) => ({ ...g, target: BigInt(g.target), saved: BigInt(g.saved) })),
  };
}

/* ---------- divisão ---------- */

/** parts null ou com menos de 2 partes desfaz a divisão. As partes precisam somar o valor da compra. */
export async function setSplit(db: Db, req: { txId: string; parts: { category: string; amount: string }[] | null }): Promise<{ parts: number }> {
  return db.transaction(async (tx) => {
    const { target } = await findTx(tx, req.txId);
    if (target.kind !== "expense") throw bad("Só dá para dividir gasto.");
    const all = { ...((await repo.getSetting<Record<string, Stored<SplitPart>[]>>(tx, SETTING_SPLITS)) ?? {}) };
    if (!req.parts || req.parts.length < 2) {
      delete all[target.id];
      await repo.setSetting(tx, SETTING_SPLITS, all);
      return { parts: 0 };
    }
    if (req.parts.length > 6) throw bad("No máximo 6 partes.");
    const parts = req.parts.map((p) => {
      if (!isCategory(p.category)) throw bad(`Categoria inválida: ${p.category}`);
      if (!/^\d+$/.test(p.amount) || BigInt(p.amount) <= 0n) throw bad("Cada parte precisa de um valor maior que zero.");
      return { category: p.category, amount: p.amount };
    });
    const total = parts.reduce((s, p) => s + BigInt(p.amount), 0n);
    const want = target.amount < 0n ? -target.amount : target.amount;
    if (total !== want) throw bad("As partes precisam somar o valor da compra.");
    all[target.id] = parts;
    await repo.setSetting(tx, SETTING_SPLITS, all);
    return { parts: parts.length };
  });
}

/* ---------- etiquetas ---------- */

/** scope "one": só esta transação. "place": todas do mesmo lugar, inclusive as próximas. */
export async function setTags(db: Db, req: { txId: string; tags: string[]; scope: "one" | "place" }): Promise<{ tags: string[] }> {
  const tags = [...new Set(req.tags.map(cleanTag).filter(Boolean))];
  if (tags.length > MAX_TAGS) throw bad(`No máximo ${MAX_TAGS} etiquetas.`);
  return db.transaction(async (tx) => {
    const { target } = await findTx(tx, req.txId);
    const perTx = { ...((await repo.getSetting<Record<string, string[]>>(tx, SETTING_TAGS)) ?? {}) };
    let rules = (await repo.getSetting<TagRule[]>(tx, SETTING_TAG_RULES)) ?? [];
    const key = nameKey(target);
    if (req.scope === "place") {
      rules = rules.filter((r) => r.key !== key);
      if (tags.length) rules.push({ key, tags, label: target.description });
      delete perTx[target.id];
    } else {
      // Tira da transação as que já vêm da regra do lugar, para não duplicar.
      const fromRule = new Set(rules.find((r) => r.key === key)?.tags ?? []);
      const own = tags.filter((t) => !fromRule.has(t));
      if (own.length) perTx[target.id] = own;
      else delete perTx[target.id];
    }
    await repo.setSetting(tx, SETTING_TAGS, perTx);
    await repo.setSetting(tx, SETTING_TAG_RULES, rules);
    return { tags };
  });
}

/* ---------- limites ---------- */

/** limit null apaga o limite da categoria. since: mês corrente quando o limite é novo. */
export async function setBudget(db: Db, req: { category: string; limit: string | null; rollover: boolean; month: string }): Promise<{ budgets: number }> {
  if (!isCategory(req.category)) throw bad(`Categoria inválida: ${req.category}`);
  if (req.limit !== null && (!/^\d+$/.test(req.limit) || BigInt(req.limit) <= 0n)) throw bad("Limite precisa ser maior que zero.");
  if (!/^\d{4}-\d{2}$/.test(req.month)) throw bad("Mês inválido.");
  return db.transaction(async (tx) => {
    const list = (await repo.getSetting<Stored<Budget>[]>(tx, SETTING_BUDGETS)) ?? [];
    const cur = list.find((b) => b.category === req.category);
    const rest = list.filter((b) => b.category !== req.category);
    const next = req.limit === null ? rest : [...rest, { category: req.category, limit: req.limit, rollover: req.rollover, since: cur?.since ?? req.month }];
    await repo.setSetting(tx, SETTING_BUDGETS, next);
    return { budgets: next.length };
  });
}

/* ---------- metas ---------- */

export async function setGoal(
  db: Db,
  req: { id?: string; name: string; target: string; saved: string; due: string } | { id: string; remove: true },
): Promise<{ goals: number }> {
  return db.transaction(async (tx) => {
    const list = (await repo.getSetting<Stored<Goal>[]>(tx, SETTING_GOALS)) ?? [];
    if ("remove" in req) {
      const next = list.filter((g) => g.id !== req.id);
      await repo.setSetting(tx, SETTING_GOALS, next);
      return { goals: next.length };
    }
    const name = req.name
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 40);
    if (!name) throw bad("Dê um nome à meta.");
    if (!/^\d+$/.test(req.target) || BigInt(req.target) <= 0n) throw bad("Valor da meta precisa ser maior que zero.");
    if (!/^\d+$/.test(req.saved)) throw bad("Valor guardado inválido.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(req.due) || Number.isNaN(Date.parse(req.due))) throw bad("Data inválida.");
    const id = req.id && list.some((g) => g.id === req.id) ? req.id : `g${Date.now().toString(36)}`;
    const goal = { id, name, target: req.target, saved: req.saved, due: req.due as ISODate };
    const next = [...list.filter((g) => g.id !== id), goal];
    await repo.setSetting(tx, SETTING_GOALS, next);
    return { goals: next.length };
  });
}
