/**
 * Lançamentos manuais e contas a receber.
 *
 * Lançamento manual: o que o Open Finance não lê (dinheiro vivo, carro, moto, imóvel, dívida com
 * alguém). Fica na tabela manual_entry e entra no patrimônio pelo valor informado.
 *
 * Conta a receber: dinheiro que alguém te deve, com valor e data. Dá baixa sozinha quando entra na
 * conta um crédito do mesmo valor (um Pix, por exemplo) a partir do dia em que foi registrada; com
 * nome do pagador informado, o texto da transação também precisa ter esse nome. A baixa é calculada
 * a cada carga, então se a transação some do banco a conta volta a ficar em aberto.
 *
 * Sem node:* aqui: roda também no navegador (modo GitHub Pages).
 */
import type { Db } from "../db/core.js";
import * as repo from "../db/repo.js";
import { addDays, type ISODate } from "../domain/dates.js";
import type { Cents } from "../domain/money.js";
import type { Account, Tx } from "../domain/types.js";
import type { ScheduledItem } from "../engines/projection.js";

export type ManualSide = "asset" | "liability";

export interface ManualItem {
  id: string;
  name: string;
  side: ManualSide;
  /** Sempre positivo; o lado diz se soma ou subtrai. */
  value: Cents;
  updatedAt: ISODate;
}

export const SETTING_RECEIVABLES = "receivables";
/** Um Pix pode chegar uns dias antes de você anotar a conta. */
export const RECEIVABLE_LOOKBACK_DAYS = 3;

export interface Receivable {
  id: string;
  name: string;
  amount: Cents;
  due: ISODate;
  /** Parte do nome de quem paga, como aparece no extrato. Vazio aceita qualquer pagador. */
  payer: string;
  createdAt: ISODate;
  /** Baixa feita à mão, quando o dinheiro veio por fora (em espécie, por exemplo). */
  paidManual?: ISODate;
  /** Preenchidos pela baixa automática ou manual. */
  paidTxId?: string;
  paidAt?: ISODate;
}

interface StoredReceivable extends Omit<Receivable, "amount" | "paidTxId" | "paidAt"> {
  amount: string;
}

const bad = (message: string) => Object.assign(new Error(message), { status: 400 });
const cleanName = (s: string, max: number) =>
  s
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
/** Até R$ 100 milhões, contra erro de digitação. */
const isCents = (s: string) => /^\d{1,11}$/.test(s);

/* ------------------------------ Lançamentos manuais ------------------------------ */

export async function loadManual(db: Db): Promise<ManualItem[]> {
  const { rows } = await db.query<{ id: string; name: string; side: ManualSide; value_cents: string | number | bigint; updated_at: string | Date }>(
    "SELECT id, name, side, value_cents, updated_at FROM manual_entry ORDER BY side, value_cents DESC, name",
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    side: r.side,
    value: BigInt(r.value_cents),
    updatedAt: (r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at)).slice(0, 10) as ISODate,
  }));
}

export async function setManual(
  db: Db,
  req: { id?: string; name: string; side: string; value: string } | { id: string; remove: true },
): Promise<{ manual: number }> {
  if ("remove" in req) {
    await db.query("DELETE FROM manual_entry WHERE id = $1", [req.id]);
  } else {
    const name = cleanName(req.name, 40);
    if (!name) throw bad("Dê um nome ao lançamento.");
    if (req.side !== "asset" && req.side !== "liability") throw bad("Diga se é bem ou dívida.");
    if (!isCents(req.value) || BigInt(req.value) <= 0n) throw bad("Valor precisa ser maior que zero.");
    const id = req.id && /^[\w-]{1,40}$/.test(req.id) ? req.id : newId("m");
    await db.query(
      `INSERT INTO manual_entry (id, name, side, value_cents, updated_at) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, side = EXCLUDED.side, value_cents = EXCLUDED.value_cents, updated_at = now()`,
      [id, name, req.side, req.value],
    );
  }
  const { rows } = await db.query<{ n: string | number }>("SELECT count(*) AS n FROM manual_entry");
  return { manual: Number(rows[0]?.n ?? 0) };
}

export function manualTotals(items: ManualItem[]) {
  const assets = items.filter((m) => m.side === "asset").reduce((s, m) => s + m.value, 0n);
  const liabilities = items.filter((m) => m.side === "liability").reduce((s, m) => s + m.value, 0n);
  return { assets, liabilities, net: assets - liabilities };
}

/* -------------------------------- Contas a receber -------------------------------- */

export async function loadReceivables(db: Db): Promise<Receivable[]> {
  const list = (await repo.getSetting<StoredReceivable[]>(db, SETTING_RECEIVABLES)) ?? [];
  return list.map((r) => ({ ...r, amount: BigInt(r.amount) }));
}

export async function setReceivable(
  db: Db,
  req:
    | { id?: string; name: string; amount: string; due: string; payer?: string; today: string }
    | { id: string; remove: true }
    | { id: string; paid: string | null },
): Promise<{ receivables: number }> {
  return db.transaction(async (tx) => {
    const list = (await repo.getSetting<StoredReceivable[]>(tx, SETTING_RECEIVABLES)) ?? [];
    let next: StoredReceivable[];
    if ("remove" in req) next = list.filter((r) => r.id !== req.id);
    else if ("paid" in req) {
      if (req.paid !== null && !isDate(req.paid)) throw bad("Data inválida.");
      if (!list.some((r) => r.id === req.id)) throw bad("Conta não encontrada.");
      next = list.map((r) => {
        if (r.id !== req.id) return r;
        const { paidManual: _, ...rest } = r;
        return req.paid === null ? rest : { ...rest, paidManual: req.paid as ISODate };
      });
    } else {
      const name = cleanName(req.name, 40);
      if (!name) throw bad("Diga o que é a conta (ex.: empréstimo para o Murilo).");
      if (!isCents(req.amount) || BigInt(req.amount) <= 0n) throw bad("Valor precisa ser maior que zero.");
      if (!isDate(req.due)) throw bad("Data inválida.");
      if (!isDate(req.today)) throw bad("Data de hoje inválida.");
      const payer = cleanName(req.payer ?? "", 40);
      const old = req.id ? list.find((r) => r.id === req.id) : undefined;
      const item: StoredReceivable = {
        id: old?.id ?? newId("r"),
        name,
        amount: req.amount,
        due: req.due as ISODate,
        payer,
        // Editar não muda o dia a partir do qual o Pix vale; só valor, nome e data prevista.
        createdAt: old?.createdAt ?? (req.today as ISODate),
        ...(old?.paidManual ? { paidManual: old.paidManual } : {}),
      };
      next = [...list.filter((r) => r.id !== item.id), item];
    }
    await repo.setSetting(tx, SETTING_RECEIVABLES, next);
    return { receivables: next.length };
  });
}

/**
 * Dá baixa nas contas a receber com os créditos que entraram. Cada crédito paga no máximo uma conta;
 * a mais antiga (pela data prevista) tem prioridade, e com nome de pagador ela vem antes das sem nome,
 * porque o casamento é mais seguro.
 */
export function settleReceivables(list: Receivable[], txs: Tx[], accounts: Account[]): Receivable[] {
  const cash = new Set(accounts.filter((a) => a.type === "checking" || a.type === "savings").map((a) => a.id));
  const credits = txs
    .filter((t) => !t.removedAt && t.amount > 0n && cash.has(t.accountId) && t.kind !== "transfer_internal" && t.kind !== "refund" && t.kind !== "investment_move")
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const used = new Set<string>();
  const order = [...list].sort((a, b) => Number(!a.payer) - Number(!b.payer) || a.due.localeCompare(b.due) || a.id.localeCompare(b.id));
  const out = new Map<string, Receivable>();
  for (const r of order) {
    const base: Receivable = { ...r, paidTxId: undefined, paidAt: undefined };
    if (r.paidManual) {
      out.set(r.id, { ...base, paidAt: r.paidManual });
      continue;
    }
    const from = addDays(r.createdAt, -RECEIVABLE_LOOKBACK_DAYS);
    const payer = norm(r.payer);
    const hit = credits.find(
      (t) => !used.has(t.id) && t.amount === r.amount && t.date >= from && (!payer || norm(`${t.description} ${t.merchantName ?? ""}`).includes(payer)),
    );
    if (hit) used.add(hit.id);
    out.set(r.id, hit ? { ...base, paidTxId: hit.id, paidAt: hit.date } : base);
  }
  return list.map((r) => out.get(r.id)!);
}

/**
 * Contas em aberto com data prevista dentro do horizonte entram na projeção como receita incerta:
 * ficam fora do cenário conservador e do Livre, como freelance. Atrasadas não entram, porque não há
 * data para quando chegam.
 */
export function receivableScheduled(list: Receivable[], from: ISODate, to: ISODate): ScheduledItem[] {
  return list
    .filter((r) => !r.paidAt && r.due >= from && r.due <= to)
    .map((r) => ({ id: `receber:${r.id}`, date: r.due, amount: r.amount, label: `A receber: ${r.name}`, certain: false }));
}
