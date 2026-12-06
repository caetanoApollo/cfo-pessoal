import { describe, expect, it } from "vitest";
import { openDb } from "../src/db/db.js";
import * as repo from "../src/db/repo.js";
import { PluggyClient } from "../src/ingest/pluggy.js";
import { runSync } from "../src/ingest/job.js";
import { reclassify } from "../src/ledger/rebuild.js";
import { loadLedgerData } from "../src/data/load.js";
import { buildDashboard } from "../src/demo/pipeline.js";
import { monthTotals } from "../src/ledger/metrics.js";
import { fakeFetch, initialState } from "./fake-pluggy.js";

const NOW = new Date("2026-03-31T15:00:00-03:00");

async function setup() {
  const state = initialState();
  const db = await openDb();
  const client = new PluggyClient("id", "secret", { fetch: fakeFetch(state), sleep: async () => {} });
  const sync = () => runSync({ db, client, itemIds: ["item-sic", "item-nu"], now: NOW });
  await sync();
  const byExt = async (ext: string) => (await repo.loadTxs(db)).find((t) => t.id === `px:${ext}` || t.externalId === ext || t.externalId === `px:${ext}`)!;
  return { db, state, sync, byExt };
}

describe("reclassificação pelo usuário", () => {
  it("trava o tipo de uma transação, muda o total do mês e sobrevive ao próximo sync", async () => {
    const { db, sync, byExt } = await setup();
    const rent = await byExt("cc-rent-2");
    expect(rent.kind).toBe("expense");
    const before = monthTotals(await repo.loadTxs(db), "2026-03").spent;
    await reclassify(db, { txId: rent.id, kind: "transfer_internal", scope: "one" });
    const after = await byExt("cc-rent-2");
    expect(after.kind).toBe("transfer_internal");
    expect(after.kindLocked).toBe(true);
    expect(monthTotals(await repo.loadTxs(db), "2026-03").spent).toBe(before - 180000n);
    expect((await byExt("cc-rent-1")).kind).toBe("expense"); // só esta
    await sync();
    expect((await byExt("cc-rent-2")).kind).toBe("transfer_internal");
    // A tela reconcilia de novo ao carregar: o tipo fixado precisa aparecer lá também.
    const d = buildDashboard(await loadLedgerData(db, NOW));
    expect(d.txs.find((t) => t.id === rent.id)!.kind).toBe("transfer_internal");
    await db.close();
  });

  it("regra para todas iguais vale para as que chegarem depois", async () => {
    const { db, state, sync, byExt } = await setup();
    const rent = await byExt("cc-rent-1");
    const r = await reclassify(db, { txId: rent.id, kind: "transfer_internal", scope: "same" });
    expect(r.changed).toBe(2);
    expect((await byExt("cc-rent-2")).kind).toBe("transfer_internal");
    state.txs["acc-cc"]!.push({ id: "cc-rent-3", accountId: "acc-cc", date: "2026-03-30T00:00:00.000Z", amount: 1800, type: "DEBIT", description: "ALUGUEL", status: "POSTED", category: null, creditCardMetadata: null });
    await sync();
    expect((await byExt("cc-rent-3")).kind).toBe("transfer_internal");
    // Voltar ao automático pela mesma regra desfaz tudo e apaga a regra.
    await reclassify(db, { txId: rent.id, kind: null, scope: "same" });
    for (const id of ["cc-rent-1", "cc-rent-2", "cc-rent-3"]) {
      const t = await byExt(id);
      expect([t.kind, t.kindLocked]).toEqual(["expense", false]);
    }
    expect(await repo.getSetting(db, "kind_rules")).toEqual([]);
    await db.close();
  });

  it("desfazer um par reclassifica a outra ponta sozinha", async () => {
    const { db, byExt } = await setup();
    const out = await byExt("cc-pix-nu");
    expect(out.kind).toBe("transfer_internal");
    await reclassify(db, { txId: out.id, kind: "expense", scope: "one" });
    expect((await byExt("cc-pix-nu")).kind).toBe("expense");
    expect((await byExt("nu-pix-in")).kind).toBe("income");
    await db.close();
  });

  it("recusa tipo inválido e transação inexistente", async () => {
    const { db, byExt } = await setup();
    const t = await byExt("cc-rent-1");
    await expect(reclassify(db, { txId: t.id, kind: "unclassified", scope: "one" })).rejects.toThrow(/Tipo inválido/);
    await expect(reclassify(db, { txId: "nada", kind: "expense", scope: "one" })).rejects.toThrow(/não encontrada/);
    await db.close();
  });
});

describe("gasto pontual", () => {
  it("conta no mês mas sai da estimativa de gasto variável", async () => {
    const { setOneOff } = await import("../src/ledger/rebuild.js");
    const { db, byExt } = await setup();
    const rent = await byExt("cc-rent-2");
    const before = buildDashboard(await loadLedgerData(db, NOW));
    await setOneOff(db, rent.id, true);
    const after = buildDashboard(await loadLedgerData(db, NOW));
    expect(after.months.find((m) => m.month === "2026-03")!.spent).toBe(before.months.find((m) => m.month === "2026-03")!.spent);
    const sum = (h: bigint[]) => h.reduce((s, v) => s + v, 0n);
    expect(sum(before.built.input.variableHistory) - sum(after.built.input.variableHistory)).toBe(180000n);
    await setOneOff(db, rent.id, false);
    expect(sum(buildDashboard(await loadLedgerData(db, NOW)).built.input.variableHistory)).toBe(sum(before.built.input.variableHistory));
    const inc = await byExt("cc-sal-1");
    await expect(setOneOff(db, inc.id, true)).rejects.toThrow(/Só uma despesa/);
    await db.close();
  });
});
