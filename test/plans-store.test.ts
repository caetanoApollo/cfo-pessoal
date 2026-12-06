import { describe, expect, it } from "vitest";
import { openDb } from "../src/db/db.js";
import * as repo from "../src/db/repo.js";
import { PluggyClient } from "../src/ingest/pluggy.js";
import { runSync } from "../src/ingest/job.js";
import { loadLedgerData } from "../src/data/load.js";
import { buildDashboard } from "../src/demo/pipeline.js";
import { setBudget, setGoal, setSplit, setTags } from "../src/ledger/plansStore.js";
import { fakeFetch, initialState } from "./fake-pluggy.js";

const NOW = new Date("2026-03-31T15:00:00-03:00");

async function setup() {
  const db = await openDb();
  const client = new PluggyClient("id", "secret", { fetch: fakeFetch(initialState()), sleep: async () => {} });
  await runSync({ db, client, itemIds: ["item-sic", "item-nu"], now: NOW });
  const expense = (await repo.loadTxs(db)).find((t) => t.kind === "expense" && t.amount < -1000n)!;
  return { db, expense };
}

describe("gravação de planos", () => {
  it("divide, recusa soma errada e desfaz", async () => {
    const { db, expense } = await setup();
    const total = -expense.amount;
    await expect(setSplit(db, { txId: expense.id, parts: [{ category: "mercado", amount: "100" }, { category: "compras", amount: "100" }] })).rejects.toThrow(/somar/);
    await setSplit(db, { txId: expense.id, parts: [{ category: "mercado", amount: String(total - 500n) }, { category: "compras", amount: "500" }] });
    let d = await loadLedgerData(db, NOW);
    expect(d.splits![expense.id]).toHaveLength(2);
    await setSplit(db, { txId: expense.id, parts: null });
    d = await loadLedgerData(db, NOW);
    expect(d.splits![expense.id]).toBeUndefined();
    await db.close();
  });

  it("etiqueta por lugar vale para as outras compras dele", async () => {
    const { db, expense } = await setup();
    await setTags(db, { txId: expense.id, tags: [" Viagem ", "viagem", "Carro"], scope: "place" });
    const d = await loadLedgerData(db, NOW);
    expect(d.tags![expense.id]).toEqual(["viagem", "carro"]);
    const same = d.txs.filter((t) => t.description === expense.description).map((t) => t.id);
    for (const id of same) expect(d.tags![id]).toContain("viagem");
    await db.close();
  });

  it("limite e meta entram nos dados; meta vira saída agendada", async () => {
    const { db } = await setup();
    await setBudget(db, { category: "mercado", limit: "60000", rollover: true, month: "2026-03" });
    await expect(setBudget(db, { category: "inventada", limit: "1", rollover: false, month: "2026-03" })).rejects.toThrow(/Categoria/);
    await setGoal(db, { name: "Moto", target: "1200000", saved: "0", due: "2026-09-30" });
    const d = buildDashboard(await loadLedgerData(db, NOW));
    expect(d.data.budgets).toEqual([{ category: "mercado", limit: 60000n, rollover: true, since: "2026-03" }]);
    expect(d.built.input.scheduled.some((s) => s.label === "Guardar para Moto" && s.date === "2026-04-01")).toBe(true);
    const id = d.data.goals![0]!.id;
    await setGoal(db, { id, remove: true });
    expect((await loadLedgerData(db, NOW)).goals).toEqual([]);
    await db.close();
  });
});
