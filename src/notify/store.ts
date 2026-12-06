/**
 * Notificações no celular (Web Push): o que fica guardado no banco.
 *
 * - push_vapid: par de chaves que assina os envios. Gerado uma vez, aleatório, e guardado no banco,
 *   que no modo GitHub Pages é o cofre criptografado. Só a chave pública sai daqui (para o navegador
 *   se inscrever).
 * - push_subscriptions: um endereço por aparelho, dado pelo serviço de push do sistema (Apple,
 *   Google, Mozilla). O conteúdo de cada aviso vai criptografado para o aparelho.
 * - push_prefs: quais avisos mandar.
 * - push_state: o que já foi avisado, para não repetir.
 *
 * Sem node:* aqui: roda também no navegador (modo GitHub Pages).
 */
import type { Db } from "../db/core.js";
import { getSetting, setSetting } from "../db/repo.js";

export const SETTING_PUSH_VAPID = "push_vapid";
export const SETTING_PUSH_SUBS = "push_subscriptions";
export const SETTING_PUSH_PREFS = "push_prefs";
export const SETTING_PUSH_STATE = "push_state";

export interface PushPrefs {
  /** Cada gasto novo que chega no sync. */
  gastos: boolean;
  /** De manhã: quanto dá para gastar hoje e o que vence. */
  resumo: boolean;
  /** Vencimento em até 2 dias, limite de categoria estourado, saldo abaixo da reserva. */
  alertas: boolean;
  /** Valores no texto do aviso (aparecem na tela bloqueada). */
  valores: boolean;
}
export const DEFAULT_PUSH_PREFS: PushPrefs = { gastos: true, resumo: true, alertas: true, valores: true };

export interface PushSubscriptionRecord {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  /** Nome do aparelho, para a lista na tela. */
  label: string;
  addedAt: string;
}

export interface PushState {
  /** Ids de gasto já avisados (ou que já existiam quando as notificações foram ligadas). */
  seen?: string[];
  /** Último dia em que o resumo saiu. */
  daily?: string;
  /** Chaves de alertas já mandados. */
  alerts?: string[];
  /** Último mês cujo fechamento foi avisado. */
  closed?: string;
  /** Segunda-feira da última semana cuja revisão foi avisada. */
  weekly?: string;
  /** Aparelho recém-inscrito: o próximo sync manda um aviso de teste. */
  test?: boolean;
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

const b64url = (bytes: Uint8Array) => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

/** Gera o par VAPID (P-256) com WebCrypto: pública no formato bruto 0x04|x|y, privada = d. */
export async function generateVapid(): Promise<VapidKeys> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const raw = new Uint8Array(65);
  raw[0] = 4;
  raw.set(fromB64url(jwk.x!), 1);
  raw.set(fromB64url(jwk.y!), 33);
  return { publicKey: b64url(raw), privateKey: jwk.d! };
}

export async function ensureVapid(db: Db): Promise<VapidKeys> {
  const cur = await getSetting<VapidKeys>(db, SETTING_PUSH_VAPID);
  if (cur?.publicKey && cur.privateKey) return cur;
  const k = await generateVapid();
  await setSetting(db, SETTING_PUSH_VAPID, k);
  return k;
}

export const loadSubs = async (db: Db) => (await getSetting<PushSubscriptionRecord[]>(db, SETTING_PUSH_SUBS)) ?? [];
export const loadPrefs = async (db: Db): Promise<PushPrefs> => ({ ...DEFAULT_PUSH_PREFS, ...((await getSetting<Partial<PushPrefs>>(db, SETTING_PUSH_PREFS)) ?? {}) });
export const loadPushState = async (db: Db) => (await getSetting<PushState>(db, SETTING_PUSH_STATE)) ?? {};

export function validSubscription(s: unknown): s is { endpoint: string; keys: { p256dh: string; auth: string } } {
  const x = s as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  return (
    !!x &&
    typeof x.endpoint === "string" &&
    x.endpoint.length < 1024 &&
    /^https:\/\//.test(x.endpoint) &&
    typeof x.keys?.p256dh === "string" &&
    typeof x.keys.auth === "string" &&
    x.keys.p256dh.length < 200 &&
    x.keys.auth.length < 100
  );
}

export async function addSubscription(db: Db, sub: { endpoint: string; keys: { p256dh: string; auth: string } }, label: string) {
  const list = (await loadSubs(db)).filter((s) => s.endpoint !== sub.endpoint);
  list.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, label: label.slice(0, 60) || "Aparelho", addedAt: new Date().toISOString() });
  await setSetting(db, SETTING_PUSH_SUBS, list);
  await setSetting(db, SETTING_PUSH_STATE, { ...(await loadPushState(db)), test: true });
  return { devices: list.length };
}

/** Tira pelo endereço (este aparelho) ou pelo id curto (outro aparelho, da lista na tela). */
export async function removeSubscription(db: Db, endpointOrId: string) {
  const all = await loadSubs(db);
  const ids = await Promise.all(all.map((s) => endpointId(s.endpoint)));
  const list = all.filter((s, i) => s.endpoint !== endpointOrId && ids[i] !== endpointOrId);
  await setSetting(db, SETTING_PUSH_SUBS, list);
  return { devices: list.length };
}

export async function setPrefs(db: Db, p: Partial<PushPrefs>) {
  const next = { ...(await loadPrefs(db)), ...p };
  await setSetting(db, SETTING_PUSH_PREFS, next);
  return next;
}

/** O que a tela precisa saber: nunca a chave privada nem os endereços. */
export interface PushInfo {
  publicKey: string | null;
  devices: { label: string; addedAt: string; id: string }[];
  prefs: PushPrefs;
}

/** Id curto de um endereço, para a tela saber se este aparelho está na lista sem ver o endereço. */
export async function endpointId(endpoint: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint)));
  return b64url(h.slice(0, 9));
}

export async function pushInfo(db: Db): Promise<PushInfo> {
  const v = await getSetting<VapidKeys>(db, SETTING_PUSH_VAPID);
  const subs = await loadSubs(db);
  return {
    publicKey: v?.publicKey ?? null,
    devices: await Promise.all(subs.map(async (s) => ({ label: s.label, addedAt: s.addedAt, id: await endpointId(s.endpoint) }))),
    prefs: await loadPrefs(db),
  };
}
