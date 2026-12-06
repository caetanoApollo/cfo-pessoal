/**
 * Inscrição deste aparelho nas notificações (Web Push). O envio é feito pelo sync: GitHub Actions no
 * modo Pages, ou o servidor local. No iPhone só funciona com o app instalado na tela de início
 * (iOS 16.4 ou mais novo).
 */
import { postJSON } from "./api";
import { endpointId } from "../src/notify/store";

export type PushSupport = "ok" | "ios-install" | "unsupported";

const standalone = () =>
  (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches) || (navigator as { standalone?: boolean }).standalone === true;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

export function pushSupport(): PushSupport {
  if (isIOS() && !standalone()) return "ios-install";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
  return "ok";
}

export const permission = () => ("Notification" in window ? Notification.permission : "denied");

/** Nome do aparelho para a lista, sem nada que identifique a pessoa. */
export function deviceLabel(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return "iPad";
  if (/Android/.test(ua)) return "Android";
  if (/Mac/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows";
  return "Navegador";
}

function keyBytes(b64: string): Uint8Array {
  const s = atob(b64.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

const sameKey = (sub: PushSubscription, key: Uint8Array) => {
  const k = sub.options.applicationServerKey;
  if (!k) return false;
  const a = new Uint8Array(k);
  return a.length === key.length && a.every((b, i) => b === key[i]);
};

/** Id deste aparelho na lista do banco, ou null se não está inscrito. */
export async function currentDeviceId(): Promise<string | null> {
  if (pushSupport() !== "ok") return null;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  return sub ? endpointId(sub.endpoint) : null;
}

export async function enablePush(): Promise<void> {
  const support = pushSupport();
  if (support === "ios-install") throw new Error("No iPhone, instale o app antes: Compartilhar, Adicionar à Tela de Início, e abra por lá.");
  if (support !== "ok") throw new Error("Este navegador não recebe notificações.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Permissão negada. Libere em Ajustes, Notificações, CFO.");
  const { publicKey } = await postJSON<{ publicKey: string }>("./api/notify/key", {});
  const key = keyBytes(publicKey);
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, key)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key as BufferSource });
  await postJSON("./api/notify/subscribe", { subscription: sub.toJSON(), label: deviceLabel() });
}

export async function disablePush(): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await postJSON("./api/notify/unsubscribe", { endpoint: sub.endpoint });
  await sub.unsubscribe();
}
