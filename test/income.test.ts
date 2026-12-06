import { describe, expect, it } from "vitest";
import { openDb } from "../src/db/db.js";
import { PluggyClient } from "../src/ingest/pluggy.js";
import { runSync } from "../src/ingest/job.js";
import { loadLedgerData } from "../src/data/load.js";
import { buildDashboard } from "../src/demo/pipeline.js";
import { passiveIncome, type IncomeEvent } from "../src/ledger/income.js";
import { planNotes } from "../src/notify/plan.js";
import { DEFAULT_PUSH_PREFS } from "../src/notify/store.js";
import { fakeFetch, initialState } from "./fake-pluggy.js";
import type { Investment } from "../src/engines/investments.js";

const NOW = new Date("2026-03-31T15:00:00-03:00");

describe("proventos", () => {
  it("o sync lê INTEREST uma vez por dia, sem duplicar, e ignora compra e venda", async () => {
    const s = initialState();
    s.investmentTxs = {
      "inv-1": [
        { id: "t1", type: "INTEREST", date: "2026-03-15T00:00:00.000Z", amount: 42.1 },
        { id: "t2", type: "BUY", date: "2026-03-01T00:00:00.000Z", amount: 1000 },
        { id: "t3", type: "INTEREST", date: "2026-02-15T00:00:00.000Z", amount: 40 },
      ],
    };
    const db = await openDb();
    const client = new PluggyClient("id", "secret", { fetch: fakeFetch(s), sleep: async () => {} });
    await runSync({ db, client, itemIds: ["item-sic", "item-nu"], now: NOW });
    await runSync({ db, client, itemIds: ["item-sic", "item-nu"], now: NOW });
    expect(s.calls.filter((c) => c.includes("/investments/inv-1/transactions"))).toHaveLength(1);
    const data = await loadLedgerData(db, NOW);
    expect(data.income!.map((e) => [e.id, e.amount])).toEqual([
      ["t1", 4210n],
      ["t3", 4000n],
    ]);
    await db.close();
  });

  it("renda passiva por mês e yield on cost só com o aplicado de quem pagou", () => {
    const inv = { id: "a", name: "FII X", code: "XPTO11", institution: "Corretora", invested: 1_000_000n } as Investment;
    const ev = (id: string, date: string, amount: bigint): IncomeEvent => ({ id, date, amount, investmentId: "a", name: "FII X", code: "XPTO11", institution: "Corretora" });
    const events = [ev("1", "2026-03-10", 8000n), ev("2", "2026-02-10", 8000n), ev("3", "2025-01-10", 9999n)];
    const p = passiveIncome(events, [inv], "2026-03-31");
    expect(p.months).toHaveLength(12);
    expect(p.months.at(-1)).toEqual({ month: "2026-03", total: 8000n });
    expect(p.last12).toBe(16000n);
    expect(p.yieldOnCost).toBeCloseTo(0.016);
    expect(passiveIncome(events, [{ ...inv, invested: null }], "2026-03-31").yieldOnCost).toBeNull();
  });

  it("avisa provento novo e aplicação vencendo, uma vez", async () => {
    const db = await openDb();
    const client = new PluggyClient("id", "secret", { fetch: fakeFetch(initialState()), sleep: async () => {} });
    await runSync({ db, client, itemIds: ["item-sic", "item-nu"], now: NOW });
    const base = buildDashboard(await loadLedgerData(db, NOW));
    await db.close();
    const today = base.data.today;
    const d = {
      ...base,
      data: {
        ...base.data,
        investments: [{ ...base.data.investments![0]!, dueDate: "2026-04-03" }],
        income: [{ id: "p1", date: today, amount: 1234n, investmentId: "x", name: "FII X", code: "XPTO11", institution: "C" }],
      },
    };
    const prefs = { ...DEFAULT_PUSH_PREFS, gastos: false, resumo: false };
    const r = planNotes(d, prefs, { seen: [] }, 10, NOW);
    const titles = r.notes.filter((n) => n.url === "./#investimentos").map((n) => n.title);
    expect(titles).toEqual(["CDB 110% vence em 3 dias", "Provento de XPTO11"]);
    expect(planNotes(d, prefs, r.state, 11, NOW).notes.filter((n) => n.url === "./#investimentos")).toEqual([]);
  });
});
