/**
 * Trancar sozinho e abrir com Face ID (modo GitHub Pages).
 *
 * Trancar: depois de X minutos com o app em segundo plano (ou fechado), a página tira os dados da
 * memória e volta para a tela de abrir. O tempo fica só neste aparelho (localStorage).
 *
 * Face ID: uma passkey deste aparelho com a extensão PRF do WebAuthn. Ao ligar, o aparelho devolve
 * 32 bytes secretos que só saem depois do Face ID; deles sai a chave (HKDF) que criptografa a
 * frase-senha guardada aqui. Para abrir, o Face ID devolve os mesmos bytes e a frase é aberta.
 * Precisa de iOS 18 ou mais novo (ou Chrome/Android com passkey); sem PRF o botão avisa e nada é
 * guardado.
 */
import { kvDel, kvGet, kvSet } from "./vault";

const LOCK_KEY = "cfo-lock-min";
const HIDDEN_KEY = "cfo-hidden-at";
export const LOCK_CHOICES = [null, 1, 5, 15, 60] as const;

export const lockMinutes = (): number | null => {
  const v = localStorage.getItem(LOCK_KEY);
  return v ? Number(v) : null;
};
export function setLockMinutes(m: number | null) {
  if (m === null) localStorage.removeItem(LOCK_KEY);
  else localStorage.setItem(LOCK_KEY, String(m));
}

/** Passou do tempo desde que o app saiu da tela? Sem registro de saída, tranca. */
export function lockDue(now = Date.now()): boolean {
  const m = lockMinutes();
  if (m === null) return false;
  const at = Number(localStorage.getItem(HIDDEN_KEY) || 0);
  return !at || now - at >= m * 60_000;
}

/** Marca a saída da tela e, na volta, avisa se é hora de trancar. Devolve a função de limpeza. */
export function watchLock(onLock: () => void): () => void {
  const leave = () => localStorage.setItem(HIDDEN_KEY, String(Date.now()));
  const on = () => {
    if (document.visibilityState === "hidden") return leave();
    if (lockDue()) onLock();
    leave();
  };
  document.addEventListener("visibilitychange", on);
  // Fechar ou recarregar a página também é sair (no pagehide a página ainda pode estar visível).
  window.addEventListener("pagehide", leave);
  return () => {
    document.removeEventListener("visibilitychange", on);
    window.removeEventListener("pagehide", leave);
  };
}

/* ---------- Face ID (passkey com PRF) ---------- */

interface BioRecord {
  credId: Uint8Array;
  prfSalt: Uint8Array;
  iv: Uint8Array;
  ct: Uint8Array;
}

type PrfResults = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } };

export const bioAvailable = () => typeof window !== "undefined" && !!window.PublicKeyCredential && window.isSecureContext;
export const bioEnabled = async () => !!(await kvGet<BioRecord>("bio"));

const rnd = (n: number) => crypto.getRandomValues(new Uint8Array(n));

async function keyFrom(prf: ArrayBuffer): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", prf, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("cfo-pessoal-faceid"), info: new Uint8Array() },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function prfGet(credId: Uint8Array, salt: Uint8Array): Promise<ArrayBuffer> {
  const a = (await navigator.credentials.get({
    publicKey: {
      challenge: rnd(32),
      allowCredentials: [{ type: "public-key", id: credId as BufferSource }],
      userVerification: "required",
      timeout: 60_000,
      extensions: { prf: { eval: { first: salt as BufferSource } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  const out = (a?.getClientExtensionResults() as PrfResults | undefined)?.prf?.results?.first;
  if (!out) throw new Error("O aparelho não devolveu a chave do Face ID.");
  return out;
}

/** Liga o Face ID neste aparelho. A frase-senha já deve ter sido conferida. */
export async function enableBio(passphrase: string): Promise<void> {
  if (!bioAvailable()) throw new Error("Este navegador não tem passkeys.");
  const prfSalt = rnd(32);
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: rnd(32),
      rp: { name: "CFO pessoal" },
      user: { id: rnd(16), name: "cfo-pessoal", displayName: "CFO pessoal" },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", userVerification: "required" },
      timeout: 60_000,
      extensions: { prf: { eval: { first: prfSalt } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("Cancelado.");
  const ext = cred.getClientExtensionResults() as PrfResults;
  if (ext.prf?.enabled === false || !ext.prf)
    throw new Error("Este aparelho criou a passkey, mas não oferece a chave derivada (PRF) que o Face ID precisa aqui. No iPhone, precisa do iOS 18 ou mais novo.");
  const credId = new Uint8Array(cred.rawId);
  const prf = ext.prf.results?.first ?? (await prfGet(credId, prfSalt));
  const key = await keyFrom(prf);
  const iv = rnd(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(passphrase)));
  await kvSet("bio", { credId, prfSalt, iv, ct } satisfies BioRecord);
}

/** Face ID e devolve a frase-senha guardada. */
export async function bioPassphrase(): Promise<string> {
  const rec = await kvGet<BioRecord>("bio");
  if (!rec) throw new Error("Face ID não está ligado neste aparelho.");
  const key = await keyFrom(await prfGet(rec.credId, rec.prfSalt));
  try {
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: rec.iv as BufferSource }, key, rec.ct as BufferSource));
  } catch {
    throw new Error("A chave do Face ID não abriu a frase guardada. Desligue e ligue de novo no Cofre.");
  }
}

export const disableBio = () => kvDel("bio");
