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

/** Uma consulta. Falha devolve o motivo (código HTTP ou "rede"), para esperar e tentar depois; 404 vira "sem nome". */
export async function lookupCnpj(cnpj: string, fetchImpl: Fetch = fetch, now = new Date()): Promise<CnpjInfo | { failed: string }> {
  try {
    const res = await fetchImpl(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (res.status === 404) return { fantasia: null, razao: null, at: now.toISOString() };
    if (!res.ok) return { failed: String(res.status) };
    const j = (await res.json()) as { nome_fantasia?: string | null; razao_social?: string | null };
    const clean = (s: string | null | undefined) => (s && s.trim() && s.trim() !== "********" ? s.trim() : null);
    return { fantasia: clean(j.nome_fantasia), razao: clean(j.razao_social), at: now.toISOString() };
  } catch (e) {
    return { failed: (e as Error).name === "TimeoutError" ? "tempo" : "rede" };
  }
}

export const SETTING_CNPJ_FAILURES = "cnpj_failures";
interface CnpjFailure {
  at: string;
  tries: number;
  reason: string;
}
/** Espera depois da n-ésima falha seguida: 6 h, 12 h, 1 dia, 2 dias... até 30 dias. */
export const retryAfterMs = (tries: number) => Math.min(30 * 86_400_000, 6 * 3_600_000 * 2 ** Math.max(0, tries - 1));

/**
 * Consulta os CNPJs ainda sem resposta guardada, devagar (a API é pública e limita abuso), no máximo
 * `limit` por vez; os que sobrarem ficam para o próximo sync. Um CNPJ que falhou espera cada vez mais
 * antes de nova tentativa, para o sync de hora em hora não repetir as mesmas consultas.
 */
export async function resolveCnpjNames(
  db: Db,
  opts: {
    fetch?: Fetch;
    limit?: number;
    pauseMs?: number;
    sleep?: (ms: number) => Promise<void>;
    now?: Date;
    /**
     * Falhas que não contam para a espera. O app no celular passa ["403"]: a BrasilAPI recusa os
     * servidores do GitHub Actions, mas responde ao celular, então essas falhas não valem para ele.
     */
    retryReasons?: string[];
  } = {},
): Promise<{ looked: number; found: number; pending: number; failed: Record<string, number>; waiting: number }> {
  const limit = opts.limit ?? 40;
  const now = opts.now ?? new Date();
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const cache = { ...((await repo.getSetting<Record<string, CnpjInfo>>(db, SETTING_CNPJ_NAMES)) ?? {}) };
  const failures = { ...((await repo.getSetting<Record<string, CnpjFailure>>(db, SETTING_CNPJ_FAILURES)) ?? {}) };
  const txs = await repo.loadTxs(db);
  const unknown = [
    ...new Set(
      txs
        .filter((t) => !t.removedAt && t.amount < 0n)
        .map(cnpjOf)
        .filter((c): c is string => !!c),
    ),
  ].filter((c) => !cache[c]);
  const retry = new Set(opts.retryReasons ?? []);
  const due = (c: string) => !failures[c] || retry.has(failures[c]!.reason) || now.getTime() - Date.parse(failures[c]!.at) >= retryAfterMs(failures[c]!.tries);
  const wanted = unknown.filter(due);
  let looked = 0;
  let found = 0;
  const failed: Record<string, number> = {};
  for (const cnpj of wanted.slice(0, limit)) {
    if (looked > 0) await sleep(opts.pauseMs ?? 400);
    const info = await lookupCnpj(cnpj, opts.fetch, now);
    looked++;
    if ("failed" in info) {
      failed[info.failed] = (failed[info.failed] ?? 0) + 1;
      failures[cnpj] = { at: now.toISOString(), tries: (failures[cnpj]?.tries ?? 0) + 1, reason: info.failed };
      // Limite da API: para por aqui, o resto fica para depois.
      if (info.failed === "429") break;
      continue;
    }
    delete failures[cnpj];
    cache[cnpj] = info;
    if (info.fantasia) found++;
  }
  if (looked) {
    await repo.setSetting(db, SETTING_CNPJ_NAMES, cache);
    await repo.setSetting(db, SETTING_CNPJ_FAILURES, failures);
  }
  return { looked, found, pending: Math.max(0, wanted.length - looked), failed, waiting: unknown.length - wanted.length };
}
