/**
 * Modo GitHub Pages: sem servidor. O banco inteiro vem criptografado do branch cfo-data do
 * repositório (arquivo cfo.enc), é aberto aqui com a frase-senha e roda num PGlite dentro da
 * página. As edições rodam o mesmo código do servidor neste banco e são gravadas de volta no
 * repositório pela API do GitHub, com um token que só você tem.
 *
 * Concorrência: a API do GitHub só aceita a gravação se o arquivo ainda for o que lemos (sha). Se o
 * sync do Actions gravou no meio, buscamos a versão nova, refazemos a edição nela e gravamos de novo.
 */
import schemaSql from "../db/schema.sql?raw";
import { migrateWith, tablesOf, wrap, type Db } from "../src/db/core";
import { loadLedgerData } from "../src/data/load";
import type { LedgerData } from "../src/demo/pipeline";
import { mutationFor, type Mutation } from "../src/server/mutations";
import { deriveKey, dumpDb, gitBlobSha, restoreDb, saltOf, seal, unseal, type Dump, type VaultKey } from "../src/vault/vault";

const REPO = (import.meta.env.VITE_CFO_REPO as string | undefined) ?? "";
const BRANCH = (import.meta.env.VITE_CFO_DATA_BRANCH as string | undefined) || "cfo-data";
const WORKFLOW_REF = (import.meta.env.VITE_CFO_WORKFLOW_REF as string | undefined) || "main";
const FILE = "cfo.enc";
const API = "https://api.github.com";

/** Ligado quando o build foi feito para o GitHub Pages (VITE_CFO_REPO=dono/repositorio). */
export const vaultMode = REPO !== "";
export const vaultRepo = REPO;

const tables = tablesOf(schemaSql);

interface State {
  db: Db;
  key: VaultKey;
  sha: string;
  /** Último conteúdo gravado, para desfazer uma edição que não conseguiu ser salva. */
  saved: Dump;
}
let state: State | null = null;
let token: string | null = null;

/* ---------- IndexedDB: chave (não exportável) e token criptografado ---------- */

function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("cfo-vault", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("kv");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("kv", mode);
      const req = fn(tx.objectStore("kv"));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => open.result.close();
    };
  });
}
const kvGet = <T>(k: string) => idb<T | undefined>("readonly", (s) => s.get(k)).catch(() => undefined);
const kvSet = (k: string, v: unknown) => idb("readwrite", (s) => s.put(v, k));
const kvDel = (k: string) => idb("readwrite", (s) => s.delete(k)).catch(() => undefined);

async function encryptText(k: VaultKey, text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv, ct: new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k.key, new TextEncoder().encode(text))) };
}
async function decryptText(k: VaultKey, box: { iv: Uint8Array; ct: Uint8Array }) {
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: box.iv as BufferSource }, k.key, box.ct as BufferSource));
}

/* ---------- GitHub ---------- */

const headers = (extra: Record<string, string> = {}) => ({
  "x-github-api-version": "2022-11-28",
  ...(token ? { authorization: `Bearer ${token}` } : {}),
  ...extra,
});

/** Lê o cofre do repositório. null quando ainda não existe (o primeiro sync não rodou). */
async function fetchRemote(): Promise<{ bytes: Uint8Array; sha: string } | null> {
  const res = await fetch(`${API}/repos/${REPO}/contents/${FILE}?ref=${encodeURIComponent(BRANCH)}`, {
    headers: headers({ accept: "application/vnd.github.raw+json" }),
    cache: "no-store",
  });
  if (res.status === 404) return null;
  if (res.status === 403 || res.status === 429) throw new Error("O GitHub limitou as leituras deste aparelho. Adicione o token no Cofre ou espere alguns minutos.");
  if (!res.ok) throw new Error(`O GitHub respondeu ${res.status} ao ler os dados.`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { bytes, sha: await gitBlobSha(bytes) };
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function newDb(): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite();
  await pg.waitReady;
  const db = wrap(pg);
  await migrateWith(db, schemaSql);
  return db;
}

async function load(key: VaultKey, remote: { bytes: Uint8Array; sha: string }): Promise<State> {
  const dump = await unseal(key, remote.bytes);
  const db = state?.db ?? (await newDb());
  await restoreDb(db, tables, dump);
  return { db, key, sha: remote.sha, saved: dump };
}

/* ---------- API para a tela ---------- */

export type UnlockResult = { ok: true } | { ok: false; error: string; empty?: boolean };

/** Abre com a chave guardada neste aparelho, se houver. */
export async function autoUnlock(): Promise<boolean> {
  const stored = await kvGet<{ key: CryptoKey; salt: Uint8Array }>("key");
  if (!stored) return false;
  try {
    const remote = await fetchRemote();
    if (!remote) return false;
    const salt = saltOf(remote.bytes);
    if (salt.some((b, i) => b !== stored.salt[i])) {
      await forget();
      return false;
    }
    state = await load({ key: stored.key, salt: stored.salt }, remote);
    await readToken();
    return true;
  } catch (e) {
    if ((e as { code?: string }).code === "BAD_KEY") await forget();
    else throw e;
    return false;
  }
}

export async function unlock(passphrase: string, remember: boolean): Promise<UnlockResult> {
  try {
    const remote = await fetchRemote();
    if (!remote) return { ok: false, empty: true, error: "Ainda não há dados no repositório. Rode o sync no GitHub Actions (ver deploy/pages/README.md)." };
    const key = await deriveKey(passphrase, saltOf(remote.bytes));
    state = await load(key, remote);
    if (remember) await kvSet("key", { key: key.key, salt: key.salt });
    await readToken();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Esquece a chave e o token deste aparelho. */
export async function forget() {
  await kvDel("key");
  await kvDel("token");
  token = null;
}

export async function ledger(): Promise<LedgerData> {
  if (!state) throw new Error("Cofre fechado.");
  return loadLedgerData(state.db);
}

export const savedAt = () => state?.saved.savedAt ?? null;
export const hasToken = () => !!token;

async function readToken() {
  const box = await kvGet<{ iv: Uint8Array; ct: Uint8Array }>("token");
  if (!box || !state) return;
  try {
    token = await decryptText(state.key, box);
  } catch {
    await kvDel("token");
  }
}

/** Guarda o token criptografado com a chave do cofre. Confere antes se ele consegue ler o repositório. */
export async function setToken(value: string | null): Promise<string | null> {
  if (!state) return "Cofre fechado.";
  if (!value) {
    token = null;
    await kvDel("token");
    return null;
  }
  const res = await fetch(`${API}/repos/${REPO}`, { headers: { authorization: `Bearer ${value.trim()}`, "x-github-api-version": "2022-11-28" } });
  if (!res.ok) return res.status === 401 ? "Token recusado pelo GitHub." : `O GitHub respondeu ${res.status}.`;
  const perms = ((await res.json()) as { permissions?: { push?: boolean } }).permissions;
  if (perms && !perms.push) return "O token não tem permissão de escrita (Contents: Read and write) neste repositório.";
  token = value.trim();
  await kvSet("token", await encryptText(state.key, token));
  return null;
}

/** Busca a versão mais nova do repositório. true se mudou. */
export async function refresh(): Promise<boolean> {
  if (!state) return false;
  const remote = await fetchRemote();
  if (!remote || remote.sha === state.sha) return false;
  state = await load(state.key, remote);
  return true;
}

async function put(): Promise<"ok" | "conflict"> {
  const s = state!;
  const dump = await dumpDb(s.db, tables);
  const bytes = await seal(s.key, dump);
  const res = await fetch(`${API}/repos/${REPO}/contents/${FILE}`, {
    method: "PUT",
    headers: headers({ "content-type": "application/json", accept: "application/vnd.github+json" }),
    body: JSON.stringify({ message: "Edição pelo app", content: toBase64(bytes), sha: s.sha, branch: BRANCH }),
  });
  if (res.status === 409 || res.status === 422) return "conflict";
  if (res.status === 401) throw new Error("O token do GitHub venceu ou foi revogado. Troque no Cofre.");
  if (res.status === 403 || res.status === 404) throw new Error("O token não pode gravar neste repositório (precisa de Contents: Read and write).");
  if (!res.ok) throw new Error(`O GitHub respondeu ${res.status} ao gravar.`);
  const body = (await res.json()) as { content?: { sha?: string } };
  state = { ...s, sha: body.content?.sha ?? (await gitBlobSha(bytes)), saved: dump };
  return "ok";
}

/** Faz a edição no banco da página e grava no repositório. Mesmo contrato do POST do servidor. */
export async function post(path: string, body: unknown): Promise<unknown> {
  if (!state) throw new Error("Cofre fechado.");
  const job = mutationFor(path, (body ?? {}) as Record<string, unknown>);
  if (job === null) throw new Error("Disponível só com o app rodando no seu computador.");
  if ("error" in job) throw new Error(job.error);
  if (!token) throw new Error("Para salvar edições, adicione o token do GitHub no botão Cofre.");
  return apply(job);
}

async function apply(job: Mutation): Promise<unknown> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const result = await job(state!.db);
    try {
      if ((await put()) === "ok") return result;
    } catch (e) {
      await restoreDb(state!.db, tables, state!.saved);
      throw e;
    }
    // Outro aparelho ou o sync gravaram antes: pega a versão nova e refaz a edição nela.
    const remote = await fetchRemote();
    if (!remote) throw new Error("O arquivo de dados sumiu do repositório.");
    state = await load(state!.key, remote);
  }
  throw new Error("Os dados mudaram várias vezes seguidas. Tente de novo.");
}

/** Pede ao GitHub Actions um sync agora e espera o arquivo mudar (até 6 minutos). */
export async function syncNow(onWait?: () => void): Promise<"updated" | "unchanged"> {
  if (!token) throw new Error("Para buscar agora, o token precisa de Actions: Read and write. Sem ele, o sync roda sozinho a cada 3 horas.");
  const res = await fetch(`${API}/repos/${REPO}/actions/workflows/sync.yml/dispatches`, {
    method: "POST",
    headers: headers({ "content-type": "application/json", accept: "application/vnd.github+json" }),
    body: JSON.stringify({ ref: WORKFLOW_REF }),
  });
  if (res.status === 403 || res.status === 404) throw new Error("O token não pode disparar o sync (precisa de Actions: Read and write).");
  if (!res.ok) throw new Error(`O GitHub respondeu ${res.status} ao pedir o sync.`);
  onWait?.();
  const until = Date.now() + 6 * 60_000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 15_000));
    if (await refresh()) return "updated";
  }
  return "unchanged";
}

export const isOpen = () => !!state;

/**
 * Substitui o cofre pelo backup do banco local (npm run vault -- backup). Serve para trazer ajustes
 * que só existem no computador: salário, recorrências confirmadas, tipos, nomes, reserva.
 * O arquivo é JSON compactado com gzip, sem criptografia; aqui ele é criptografado com a chave do cofre.
 */
export async function importBackup(file: Blob): Promise<{ txs: number }> {
  if (!state) throw new Error("Cofre fechado.");
  if (!token) throw new Error("Para gravar o backup, adicione o token do GitHub primeiro.");
  let dump: Dump;
  try {
    const raw = new Uint8Array(await file.arrayBuffer());
    const gz = raw[0] === 0x1f && raw[1] === 0x8b;
    const text = gz ? await new Response(new Blob([raw as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"))).text() : new TextDecoder().decode(raw);
    dump = JSON.parse(text) as Dump;
  } catch {
    throw new Error("Esse arquivo não é um backup do CFO pessoal.");
  }
  if (dump?.v !== 1 || typeof dump.tables !== "object" || !Array.isArray(dump.tables.ledger_transaction)) throw new Error("Esse arquivo não é um backup do CFO pessoal.");
  const txs = dump.tables.ledger_transaction.length;
  await apply(async (db) => {
    await restoreDb(db, tables, dump);
    return null;
  });
  return { txs };
}
