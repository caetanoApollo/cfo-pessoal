/**
 * Lista de itens do MeuPluggy que o app sincroniza: os do .env (PLUGGY_ITEM_IDS) somados aos
 * adicionados pelo Pluggy Connect ou por webhook, guardados no banco local.
 */
import type { Db } from "../db/db.js";
import { getSetting, setSetting } from "../db/repo.js";

export const SETTING_ITEMS = "pluggy_item_ids";
const ITEM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isItemId(v: unknown): v is string {
  return typeof v === "string" && ITEM_ID.test(v);
}

export async function knownItemIds(db: Db, fromEnv: string[]): Promise<string[]> {
  const saved = (await getSetting<string[]>(db, SETTING_ITEMS)) ?? [];
  return [...new Set([...fromEnv, ...saved])];
}

/** Devolve true quando o item é novo na lista. */
export async function addItemId(db: Db, itemId: string): Promise<boolean> {
  if (!isItemId(itemId)) throw new Error(`itemId inválido: ${itemId}`);
  const saved = (await getSetting<string[]>(db, SETTING_ITEMS)) ?? [];
  if (saved.includes(itemId)) return false;
  await setSetting(db, SETTING_ITEMS, [...saved, itemId]);
  return true;
}

/** Tira da lista salva. As transações já gravadas continuam no histórico. */
export async function removeItemId(db: Db, itemId: string): Promise<void> {
  const saved = (await getSetting<string[]>(db, SETTING_ITEMS)) ?? [];
  await setSetting(db, SETTING_ITEMS, saved.filter((i) => i !== itemId));
}
