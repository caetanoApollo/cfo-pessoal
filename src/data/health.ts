/**
 * Saúde dos dados: estado de cada banco, validade da autorização do MeuPluggy, últimos syncs e
 * consultas de CNPJ. Alimenta a tela Saúde dos dados e os alertas de banco parado.
 * Sem node:* aqui: roda também no navegador (modo GitHub Pages).
 */
import type { Db } from "../db/core.js";
import { getSetting, type ConnectionRow } from "../db/repo.js";
import { SETTING_CNPJ_FAILURES, SETTING_CNPJ_NAMES, retryAfterMs } from "../ingest/cnpj.js";

/** Validade da autorização de cada item, como a Pluggy informa (consentExpiresAt). */
export const SETTING_CONSENT = "connection_consent";
/** Quantos syncs ficam guardados no banco (um por hora: pouco mais de uma semana). */
export const SYNC_RUNS_KEPT = 200;
/** Sem leitura nova do banco por mais que isso, os dados estão parados. */
export const STALE_HOURS = 36;

export interface HealthConnection {
  id: string;
  institution: string;
  status: string;
  lastError: string | null;
  /** Quando o banco atualizou os dados do lado da Pluggy. */
  providerUpdatedAt: string | null;
  /** Quando o nosso sync leu este item. */
  lastSyncAt: string | null;
  consentExpiresAt: string | null;
  accounts: number;
}

export interface HealthSync {
  at: string;
  ok: boolean;
  inserted: number;
  updated: number;
  items: { institution: string; status: string; ok: boolean; error?: string; transactionsRead: number }[];
  warnings: string[];
}

export interface DataHealth {
  connections: HealthConnection[];
  /** Mais recente primeiro. */
  syncs: HealthSync[];
  cnpj: { names: number; failures: number; waiting: number; reasons: Record<string, number> };
}

const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0) || 0);

export async function loadHealth(db: Db, connections: ConnectionRow[], accountsByConnection: Map<string, number>, now: Date, limit = 24): Promise<DataHealth> {
  const consent = (await getSetting<Record<string, string | null>>(db, SETTING_CONSENT)) ?? {};
  const { rows } = await db.query<{ started_at: unknown; ok: boolean | null; report: unknown }>(
    "SELECT started_at, ok, report FROM sync_run ORDER BY started_at DESC LIMIT $1",
    [limit],
  );
  const syncs: HealthSync[] = rows.map((r) => {
    const rep = (typeof r.report === "string" ? JSON.parse(r.report) : (r.report ?? {})) as Record<string, unknown>;
    const items = Array.isArray(rep.items) ? (rep.items as Record<string, unknown>[]) : [];
    return {
      at: r.started_at instanceof Date ? r.started_at.toISOString() : String(r.started_at),
      ok: r.ok !== false,
      inserted: num(rep.inserted),
      updated: num(rep.updated),
      items: items.map((i) => ({
        institution: String(i.institution ?? "?"),
        status: String(i.status ?? "?"),
        ok: i.ok !== false,
        ...(i.error ? { error: String(i.error) } : {}),
        transactionsRead: num(i.transactionsRead),
      })),
      warnings: Array.isArray(rep.warnings) ? (rep.warnings as unknown[]).map(String).slice(0, 20) : [],
    };
  });
  const names = (await getSetting<Record<string, { fantasia?: string | null }>>(db, SETTING_CNPJ_NAMES)) ?? {};
  const fails = (await getSetting<Record<string, { at: string; tries: number; reason: string }>>(db, SETTING_CNPJ_FAILURES)) ?? {};
  const reasons: Record<string, number> = {};
  let waiting = 0;
  for (const f of Object.values(fails)) {
    reasons[f.reason] = (reasons[f.reason] ?? 0) + 1;
    if (now.getTime() - Date.parse(f.at) < retryAfterMs(f.tries)) waiting++;
  }
  return {
    connections: connections.map((c) => ({
      id: c.id,
      institution: c.institutionName,
      status: c.status,
      lastError: c.lastError,
      providerUpdatedAt: c.providerUpdatedAt,
      lastSyncAt: c.lastSyncAt,
      consentExpiresAt: consent[c.id] ?? null,
      accounts: accountsByConnection.get(c.id) ?? 0,
    })),
    syncs,
    cnpj: { names: Object.values(names).filter((n) => n?.fantasia).length, failures: Object.keys(fails).length, waiting, reasons },
  };
}

/** Dias até a autorização expirar (negativo: já expirou); null se a Pluggy não informou. */
export function consentDays(c: Pick<HealthConnection, "consentExpiresAt">, now: Date): number | null {
  if (!c.consentExpiresAt) return null;
  return Math.floor((Date.parse(c.consentExpiresAt) - now.getTime()) / 86_400_000);
}

/** Horas desde a última atualização do banco (ou do nosso sync, se o banco não informou). */
export function hoursSince(c: Pick<HealthConnection, "providerUpdatedAt" | "lastSyncAt">, now: Date): number | null {
  const at = c.providerUpdatedAt ?? c.lastSyncAt;
  return at ? (now.getTime() - Date.parse(at)) / 3_600_000 : null;
}

/** O que a tela e os alertas consideram problema numa conexão. */
export function connectionProblem(c: HealthConnection, now: Date): "erro" | "consentimento" | "parado" | null {
  if (c.status !== "UPDATED" && c.status !== "UPDATING") return "erro";
  const days = consentDays(c, now);
  if (days !== null && days <= 7) return "consentimento";
  const h = hoursSince(c, now);
  if (h !== null && h > STALE_HOURS) return "parado";
  return null;
}
