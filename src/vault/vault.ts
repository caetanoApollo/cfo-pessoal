/**
 * Cofre do modo GitHub Pages: o banco inteiro vira um arquivo criptografado (cfo.enc) guardado no
 * branch cfo-data do repositório. O GitHub Actions abre, sincroniza com a Pluggy e fecha de novo; o
 * navegador abre com a sua frase-senha e grava as edições no mesmo arquivo.
 *
 * Formato: "CFO1" | sal (16 bytes) | IV (12 bytes) | AES-256-GCM( gzip( JSON ) ).
 * Chave: PBKDF2-SHA256 da frase-senha com o sal, 600 mil iterações. O cabeçalho entra como dado
 * autenticado, então trocar o sal ou a versão invalida o arquivo.
 *
 * O repositório é público: qualquer um baixa o arquivo. A segurança depende só da frase-senha, que
 * precisa ser longa (5 ou mais palavras aleatórias). Usa só WebCrypto e CompressionStream, que
 * existem no navegador e no Node 22.
 */
import type { Db } from "../db/core.js";

const MAGIC = new TextEncoder().encode("CFO1");
export const PBKDF2_ITERATIONS = 600_000;
const HEADER = MAGIC.length + 16 + 12;

export interface VaultKey {
  key: CryptoKey;
  salt: Uint8Array;
}

export interface Dump {
  v: 1;
  savedAt: string;
  tables: Record<string, unknown[]>;
}

const subtle = () => globalThis.crypto.subtle;

export async function deriveKey(passphrase: string, salt: Uint8Array = globalThis.crypto.getRandomValues(new Uint8Array(16))): Promise<VaultKey> {
  const base = await subtle().importKey("raw", new TextEncoder().encode(passphrase.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  const key = await subtle().deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations: PBKDF2_ITERATIONS },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  return { key, salt };
}

/** Sal do arquivo, para derivar a chave antes de abrir. */
export function saltOf(file: Uint8Array): Uint8Array {
  if (file.length < HEADER || !MAGIC.every((b, i) => file[i] === b)) throw new Error("Arquivo do cofre inválido.");
  return file.slice(MAGIC.length, MAGIC.length + 16);
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

export async function seal(k: VaultKey, dump: Dump): Promise<Uint8Array> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const head = new Uint8Array(HEADER);
  head.set(MAGIC, 0);
  head.set(k.salt, MAGIC.length);
  head.set(iv, MAGIC.length + 16);
  const plain = await pipe(new TextEncoder().encode(JSON.stringify(dump)), new CompressionStream("gzip"));
  const ct = new Uint8Array(
    await subtle().encrypt({ name: "AES-GCM", iv, additionalData: head.slice(0, MAGIC.length + 16) }, k.key, plain as BufferSource),
  );
  const out = new Uint8Array(HEADER + ct.length);
  out.set(head, 0);
  out.set(ct, HEADER);
  return out;
}

export async function unseal(k: VaultKey, file: Uint8Array): Promise<Dump> {
  const salt = saltOf(file);
  if (salt.some((b, i) => b !== k.salt[i])) throw new Error("A chave foi derivada com outro sal.");
  const iv = file.slice(MAGIC.length + 16, HEADER);
  let plain: Uint8Array;
  try {
    plain = new Uint8Array(
      await subtle().decrypt({ name: "AES-GCM", iv, additionalData: file.slice(0, MAGIC.length + 16) }, k.key, file.slice(HEADER) as BufferSource),
    );
  } catch {
    throw Object.assign(new Error("Frase-senha errada ou arquivo corrompido."), { code: "BAD_KEY" });
  }
  const dump = JSON.parse(new TextDecoder().decode(await pipe(plain, new DecompressionStream("gzip")))) as Dump;
  if (dump.v !== 1 || !dump.tables) throw new Error("Versão do cofre desconhecida.");
  return dump;
}

/** Copia todas as tabelas para JSON. json_agg mantém datas como texto ISO, sem mudar de fuso. */
export async function dumpDb(db: Db, tables: string[]): Promise<Dump> {
  const out: Record<string, unknown[]> = {};
  for (const t of tables) {
    const { rows } = await db.query<{ data: string | null }>(`SELECT json_agg(x)::text AS data FROM ${t} x`);
    out[t] = rows[0]?.data ? (JSON.parse(rows[0].data) as unknown[]) : [];
  }
  return { v: 1, savedAt: new Date().toISOString(), tables: out };
}

/** Substitui o conteúdo do banco pelo do dump. Tabelas que o dump não traz ficam vazias. */
export async function restoreDb(db: Db, tables: string[], dump: Dump): Promise<void> {
  await db.transaction(async (tx) => {
    for (const t of [...tables].reverse()) await tx.query(`DELETE FROM ${t}`);
    for (const t of tables) {
      const rows = dump.tables[t];
      if (!rows?.length) continue;
      await tx.query(`INSERT INTO ${t} SELECT * FROM json_populate_recordset(NULL::${t}, $1::json)`, [JSON.stringify(rows)]);
    }
    // Colunas bigserial: a sequência continua depois do maior id copiado.
    const { rows: serial } = await tx.query<{ t: string; c: string }>(
      "SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND column_default LIKE 'nextval%'",
    );
    for (const { t, c } of serial)
      await tx.query(`SELECT setval(pg_get_serial_sequence('${t}', '${c}'), COALESCE((SELECT max(${c}) FROM ${t}), 0) + 1, false)`);
  });
}

/** Id de blob do git (SHA-1 de "blob <tamanho>\0<conteúdo>"), o "sha" que a API do GitHub pede para atualizar. */
export async function gitBlobSha(bytes: Uint8Array): Promise<string> {
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head, 0);
  all.set(bytes, head.length);
  const h = new Uint8Array(await subtle().digest("SHA-1", all as BufferSource));
  return [...h].map((b) => b.toString(16).padStart(2, "0")).join("");
}
