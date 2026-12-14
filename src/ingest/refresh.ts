/**
 * Pede à Pluggy uma leitura nova de cada banco antes do sync, para os dados não dependerem só da
 * atualização automática dela (de 6 em 6 horas ou mais). PATCH /items vale no máximo 1 vez por
 * hora por item, e a leitura termina alguns minutos depois: esperamos o item sair de UPDATING até
 * um limite e, se não sair, o sync lê o que já houver e a leitura nova entra na próxima rodada.
 *
 * Se a Pluggy recusar o pedido com 4xx (fora 429), paramos de pedir por um dia para não encher o
 * log nem gastar a cota; 429 só pula esta rodada.
 */
import type { Db } from "../db/db.js";
import { getSetting, setSetting } from "../db/repo.js";
import { PluggyError, type PluggyClient, type PluggyItem } from "./pluggy.js";

export const SETTING_REFRESH = "pluggy_refresh";
/** Não pede de novo se o banco foi lido há menos que isto. */
export const REFRESH_MIN_AGE_MS = 50 * 60_000;
export const REFRESH_BLOCK_MS = 24 * 3600_000;

interface RefreshState {
  /** itemId -> instante (ISO) até quando não pedir. */
  blocked: Record<string, string>;
}

export interface RefreshResult {
  asked: number;
  skipped: number;
  /** Código HTTP (ou "ok") -> quantos itens. Só códigos: o log do Actions é público. */
  codes: Record<string, number>;
  finished: number;
  stillUpdating: number;
}

type Client = Pick<PluggyClient, "item" | "updateItem">;

export async function refreshItems(
  db: Db,
  client: Client,
  itemIds: string[],
  opts: { now?: () => number; sleep?: (ms: number) => Promise<void>; maxWaitMs?: number; pollMs?: number } = {},
): Promise<RefreshResult> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const maxWait = opts.maxWaitMs ?? 180_000;
  const poll = opts.pollMs ?? 15_000;
  const state = (await getSetting<RefreshState>(db, SETTING_REFRESH)) ?? { blocked: {} };
  const r: RefreshResult = { asked: 0, skipped: 0, codes: {}, finished: 0, stillUpdating: 0 };
  const count = (k: string) => (r.codes[k] = (r.codes[k] ?? 0) + 1);
  const waiting: string[] = [];

  for (const id of itemIds) {
    const until = state.blocked[id];
    if (until && Date.parse(until) > now()) {
      r.skipped++;
      continue;
    }
    let item: PluggyItem;
    try {
      item = await client.item(id);
    } catch {
      r.skipped++;
      continue;
    }
    const age = item.lastUpdatedAt ? now() - Date.parse(item.lastUpdatedAt) : Infinity;
    if (item.status === "UPDATING" || item.status === "WAITING_USER_ACTION" || item.status === "LOGIN_ERROR" || age < REFRESH_MIN_AGE_MS) {
      r.skipped++;
      continue;
    }
    r.asked++;
    try {
      await client.updateItem(id);
      count("ok");
      delete state.blocked[id];
      waiting.push(id);
    } catch (e) {
      const status = e instanceof PluggyError ? e.status : 0;
      count(String(status || "erro"));
      if (status >= 400 && status < 500 && status !== 429) state.blocked[id] = new Date(now() + REFRESH_BLOCK_MS).toISOString();
    }
  }
  await setSetting(db, SETTING_REFRESH, state);

  const start = now();
  let pending = waiting;
  while (pending.length && now() - start < maxWait) {
    await sleep(poll);
    const next: string[] = [];
    for (const id of pending) {
      const item = await client.item(id).catch(() => null);
      if (item && (item.status === "UPDATING" || item.status === "MERGING")) next.push(id);
      else r.finished++;
    }
    pending = next;
  }
  r.stillUpdating = pending.length;
  return r;
}
