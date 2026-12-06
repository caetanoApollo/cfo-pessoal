import { describe, expect, it } from "vitest";
import { buildDemoData } from "../src/demo/dataset.js";
import { buildDashboard } from "../src/demo/pipeline.js";
import { planNotes } from "../src/notify/plan.js";
import { DEFAULT_PUSH_PREFS } from "../src/notify/store.js";
import { connectionProblem, loadHealth, SETTING_CONSENT, type DataHealth, type HealthConnection } from "../src/data/health.js";
import { openDb } from "../src/db/db.js";
import * as repo from "../src/db/repo.js";

const now = new Date("2026-12-06T15:00:00Z");
const conn = (o: Partial<HealthConnection>): HealthConnection => ({
  id: "c1",
  institution: "Banco Exemplo",
  status: "UPDATED",
  lastError: null,
  providerUpdatedAt: "2026-12-06T10:00:00Z",
  lastSyncAt: "2026-12-06T14:17:00Z",
  consentExpiresAt: null,
  accounts: 2,
  ...o,
});

describe("saúde dos dados", () => {
  it("classifica erro, consentimento e dados parados", () => {
    expect(connectionProblem(conn({}), now)).toBeNull();
    expect(connectionProblem(conn({ status: "LOGIN_ERROR" }), now)).toBe("erro");
    expect(connectionProblem(conn({ consentExpiresAt: "2026-12-10T00:00:00Z" }), now)).toBe("consentimento");
    expect(connectionProblem(conn({ providerUpdatedAt: "2026-12-04T10:00:00Z" }), now)).toBe("parado");
  });

  it("avisa cada problema uma vez, levando para a tela de saúde", () => {
    const base = buildDashboard(buildDemoData("2026-12-06"));
    const health: DataHealth = {
      connections: [conn({ id: "a", status: "LOGIN_ERROR" }), conn({ id: "b", institution: "Outro", consentExpiresAt: "2026-12-10T00:00:00Z" })],
      syncs: [{ at: now.toISOString(), ok: false, inserted: 0, updated: 0, warnings: [], items: [{ institution: "Terceiro", status: "?", ok: false, error: "500", transactionsRead: 0 }] }],
      cnpj: { names: 0, failures: 0, waiting: 0, reasons: {} },
    };
    const d = { ...base, data: { ...base.data, health } };
    const prefs = { ...DEFAULT_PUSH_PREFS, gastos: false, resumo: false };
    const r = planNotes(d, prefs, { seen: [] }, 10, now);
    const mine = r.notes.filter((n) => n.url === "./#saude");
    expect(mine.map((n) => n.title)).toEqual(["Banco Exemplo: conexão com problema", "Outro: autorização vence em 3 dias", "Falha ao ler Terceiro"]);
    expect(planNotes(d, prefs, r.state, 11, now).notes.filter((n) => n.url === "./#saude")).toEqual([]);
  });

  it("lê validade da autorização e syncs, e guarda só os últimos syncs", async () => {
    const db = await openDb(undefined, "");
    await db.query("INSERT INTO institution (id, name) VALUES ('i','Banco')");
    await db.query("INSERT INTO connection (id, institution_id, pluggy_item_id, status) VALUES ('c','i','c','UPDATED')");
    await repo.setSetting(db, SETTING_CONSENT, { c: "2027-03-01T00:00:00Z" });
    for (let i = 0; i < 5; i++)
      await repo.recordSyncRun(db, new Date(now.getTime() - i * 3_600_000).toISOString(), i !== 1, { inserted: i, updated: 0, items: [{ institution: "Banco", status: "UPDATED", ok: i !== 1 }], warnings: [] }, 3);
    const h = await loadHealth(db, await repo.loadConnections(db), new Map([["c", 1]]), now);
    expect(h.connections[0]!.consentExpiresAt).toBe("2027-03-01T00:00:00Z");
    expect(h.syncs.map((s) => s.inserted)).toEqual([0, 1, 2]);
    expect(h.syncs[1]!.ok).toBe(false);
    await db.close();
  });
});
