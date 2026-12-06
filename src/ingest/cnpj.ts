/**
 * Nome fantasia pelo CNPJ. O CNPJ vem em Pix e boletos para empresa ("PAGAMENTO PIX|11222333000181
 * ASSOCIACAO ...") e às vezes em merchant.cnpj da Pluggy. Compra no débito não traz CNPJ: para essas,
 * o nome é o que o usuário der na tela.
 *
 * Consulta a BrasilAPI (dados abertos da Receita, gratuita, sem chave). Só CNPJ com dígitos
 * verificadores válidos sai do computador; CPF nunca é enviado. Cada CNPJ é consultado uma vez e o
 * resultado (inclusive "não tem nome fantasia") fica no banco local.
 */
import type { Db } from "../db/db.js";
import * as repo from "../db/repo.js";
import { cnpjOf } from "../ledger/cnpj.js";
export { cnpjOf, fantasiaNames, isValidCnpj, type CnpjInfo } from "../ledger/cnpj.js";
import type { CnpjInfo } from "../ledger/cnpj.js";

export const SETTING_CNPJ_NAMES = "cnpj_names";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Uma consulta. Null quando a API falhou (tenta de novo no próximo sync); 404 vira "sem nome". */
export async function lookupCnpj(cnpj: string, fetchImpl: Fetch = fetch, now = new Date()): Promise<CnpjInfo | null> {
  try {
    const res = await fetchImpl(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (res.status === 404) return { fantasia: null, razao: null, at: now.toISOString() };
    if (!res.ok) return null;
    const j = (await res.json()) as { nome_fantasia?: string | null; razao_social?: string | null };
    const clean = (s: string | null | undefined) => (s && s.trim() && s.trim() !== "********" ? s.trim() : null);
    return { fantasia: clean(j.nome_fantasia), razao: clean(j.razao_social), at: now.toISOString() };
  } catch {
    return null;
  }
}

/**
 * Consulta os CNPJs ainda sem resposta guardada, devagar (a API é pública e limita abuso), no máximo
 * `limit` por vez; os que sobrarem ficam para o próximo sync.
 */
export async function resolveCnpjNames(
  db: Db,
  opts: { fetch?: Fetch; limit?: number; pauseMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ looked: number; found: number; pending: number }> {
  const limit = opts.limit ?? 40;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const cache = { ...((await repo.getSetting<Record<string, CnpjInfo>>(db, SETTING_CNPJ_NAMES)) ?? {}) };
  const txs = await repo.loadTxs(db);
  const wanted = [
    ...new Set(
      txs
        .filter((t) => !t.removedAt && t.amount < 0n)
        .map(cnpjOf)
        .filter((c): c is string => !!c),
    ),
  ].filter((c) => !cache[c]);
  let looked = 0;
  let found = 0;
  for (const cnpj of wanted.slice(0, limit)) {
    if (looked > 0) await sleep(opts.pauseMs ?? 400);
    const info = await lookupCnpj(cnpj, opts.fetch);
    looked++;
    if (!info) continue;
    cache[cnpj] = info;
    if (info.fantasia) found++;
  }
  if (looked) await repo.setSetting(db, SETTING_CNPJ_NAMES, cache);
  return { looked, found, pending: Math.max(0, wanted.length - limit) };
}
