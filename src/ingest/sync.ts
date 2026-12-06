import type { ISODate } from "../domain/dates.js";
import type { Tx } from "../domain/types.js";

export interface SyncWindow {
  accountId: string;
  /** Período efetivamente lido do provedor. Só transações dentro dele podem ser marcadas como removidas. */
  from: ISODate;
  to: ISODate;
}

export interface SyncResult {
  txs: Tx[];
  inserted: number;
  updated: number;
  markedRemoved: number;
  restored: number;
}

/**
 * Upsert idempotente por (accountId, externalId). Transações que somem da origem recebem
 * removedAt em vez de serem apagadas; se reaparecerem, voltam. Campos definidos pelo usuário
 * (categoria, merchant, kind fixado) nunca são sobrescritos pela leitura.
 * Rodar duas vezes com a mesma entrada produz o mesmo resultado.
 */
export function mergeSync(
  existing: Tx[],
  incoming: Tx[],
  windows: SyncWindow[],
  nowIso: string,
  newId: (t: Tx) => string,
): SyncResult {
  const key = (t: Pick<Tx, "accountId" | "externalId">) => `${t.accountId}\u0000${t.externalId}`;
  const byKey = new Map(existing.map((t) => [key(t), t]));
  const seen = new Set<string>();
  const out = new Map<string, Tx>(existing.map((t) => [key(t), { ...t }]));
  let inserted = 0;
  let updated = 0;
  let restored = 0;
  let markedRemoved = 0;

  for (const inc of incoming) {
    const k = key(inc);
    seen.add(k);
    const cur = byKey.get(k);
    if (!cur) {
      out.set(k, { ...inc, id: inc.id || newId(inc), removedAt: null });
      inserted++;
      continue;
    }
    const next: Tx = { ...cur };
    let changed = false;
    if (cur.removedAt) {
      next.removedAt = null;
      restored++;
      changed = true;
    }
    if (cur.amount !== inc.amount || cur.date !== inc.date || cur.description !== inc.description) {
      next.amount = inc.amount;
      next.date = inc.date;
      next.description = inc.description;
      changed = true;
    }
    if (inc.installmentNumber !== undefined && cur.installmentNumber !== inc.installmentNumber) {
      next.installmentNumber = inc.installmentNumber;
      next.installmentTotal = inc.installmentTotal ?? null;
      changed = true;
    }
    // A fatura de uma compra pode só ser informada depois; a origem nunca apaga uma já conhecida.
    if (inc.billId && cur.billId !== inc.billId) {
      next.billId = inc.billId;
      changed = true;
    }
    if (changed) updated++;
    out.set(k, next);
  }

  for (const cur of existing) {
    const k = key(cur);
    if (seen.has(k) || cur.removedAt) continue;
    const covered = windows.some((w) => w.accountId === cur.accountId && cur.date >= w.from && cur.date <= w.to);
    if (!covered) continue;
    out.set(k, { ...out.get(k)!, removedAt: nowIso });
    markedRemoved++;
  }

  return { txs: [...out.values()], inserted, updated, markedRemoved, restored };
}
