import { describe, expect, it } from "vitest";
import { openDb } from "../src/db/db.js";
import { PluggyClient } from "../src/ingest/pluggy.js";
import { runSync } from "../src/ingest/job.js";
import { loadLedgerData } from "../src/data/load.js";
import { buildDashboard } from "../src/demo/pipeline.js";
import { mutationFor } from "../src/server/mutations.js";
import { settleReceivables, receivableScheduled, type Receivable } from "../src/ledger/manual.js";
import { planNotes } from "../src/notify/plan.js";
import { DEFAULT_PUSH_PREFS } from "../src/notify/store.js";
import type { Account, Tx } from "../src/domain/types.js";
import type { Db } from "../src/db/core.js";
import { fakeFetch, initialState } from "./fake-pluggy.js";

const NOW = new Date("2026-03-31T15:00:00-03:00");

async function synced() {
  const db = await openDb();
  const client = new PluggyClient("id", "secret", { fetch: fakeFetch(initialState()), sleep: async () => {} });
  await runSync({ db, client, itemIds: ["item-sic", "item-nu"], now: NOW });
  return db;
}

async function run(db: Db, path: string, body: Record<string, unknown>) {
  const job = mutationFor(path, body);
  if (!job || "error" in job) throw new Error(job ? job.error : "rota desconhecida");
  return job(db);
}

describe("lançamentos manuais", () => {
  it("bem soma e dívida subtrai do patrimônio, na curva toda", async () => {
    const db = await synced();
    const before = buildDashboard(await loadLedgerData(db, NOW));
    await run(db, "/api/manual", { name: "Fiesta 2013", side: "asset", value: "3000000" });
    await run(db, "/api/manual", { name: "Dívida com o Murilo", side: "liability", value: "50000" });
    const after = buildDashboard(await loadLedgerData(db, NOW));
    expect(after.data.manual).toHaveLength(2);
    expect(after.worth.net - before.worth.net).toBe(3000000n - 50000n);
    expect(after.worth.liabilities - before.worth.liabilities).toBe(50000n);
    // Sem histórico: o valor de hoje entra em toda a curva, sem salto.
    expect(after.worthSeries[0]!.net - before.worthSeries[0]!.net).toBe(2950000n);
    expect(after.worthSeries.at(-1)!.net - before.worthSeries.at(-1)!.net).toBe(2950000n);

    const car = after.data.manual!.find((m) => m.name === "Fiesta 2013")!;
    await run(db, "/api/manual", { id: car.id, name: "Fiesta 2013", side: "asset", value: "2800000" });
    expect((await loadLedgerData(db, NOW)).manual!.find((m) => m.id === car.id)!.value).toBe(2800000n);
    await run(db, "/api/manual", { id: car.id, remove: true });
    expect((await loadLedgerData(db, NOW)).manual).toHaveLength(1);
    await db.close();
  });

  it("recusa nome vazio, lado errado e valor zero", async () => {
    const db = await openDb();
    await expect(run(db, "/api/manual", { name: " ", side: "asset", value: "100" })).rejects.toThrow(/nome/);
    await expect(run(db, "/api/manual", { name: "X", side: "outro", value: "100" })).rejects.toThrow(/bem ou dívida/);
    await expect(run(db, "/api/manual", { name: "X", side: "asset", value: "0" })).rejects.toThrow(/maior que zero/);
    expect(mutationFor("/api/manual", { name: "X" })).toHaveProperty("error");
    await db.close();
  });
});

const acc = (id: string, type: Account["type"]): Account => ({ id, name: id, type }) as Account;
const tx = (id: string, date: string, amount: bigint, description: string, kind: Tx["kind"] = "income", accountId = "cc"): Tx =>
  ({ id, accountId, externalId: id, date, amount, description, kind }) as Tx;
const rec = (o: Partial<Receivable>): Receivable => ({ id: "r", name: "Site", amount: 150000n, due: "2026-03-20", payer: "", createdAt: "2026-03-10", ...o });

describe("contas a receber", () => {
  const accounts = [acc("cc", "checking"), acc("card", "credit_card")];

  it("dá baixa com crédito do mesmo valor a partir do registro, um crédito por conta", () => {
    const txs = [
      tx("old", "2026-03-01", 150000n, "PIX RECEBIDO FULANO"), // antes do registro (menos 3 dias)
      tx("t1", "2026-03-15", 150000n, "PIX RECEBIDO FULANO"),
      tx("t2", "2026-03-16", 150001n, "PIX RECEBIDO FULANO"), // centavo diferente
    ];
    const out = settleReceivables([rec({ id: "a" }), rec({ id: "b" })], txs, accounts);
    expect(out.map((r) => r.paidTxId)).toEqual(["t1", undefined]);
    expect(out[0]!.paidAt).toBe("2026-03-15");
  });

  it("aceita Pix que chegou até 3 dias antes do registro", () => {
    const out = settleReceivables([rec({})], [tx("t", "2026-03-07", 150000n, "PIX")], accounts);
    expect(out[0]!.paidTxId).toBe("t");
  });

  it("com pagador, exige o nome no texto, sem acento nem caixa", () => {
    const txs = [tx("x", "2026-03-12", 150000n, "PIX RECEBIDO OUTRA PESSOA"), tx("y", "2026-03-13", 150000n, "PIX RECEBIDO JOAO CONSERTTA")];
    const out = settleReceivables([rec({ payer: "João" })], txs, accounts);
    expect(out[0]!.paidTxId).toBe("y");
  });

  it("ignora transferência para si, estorno, cartão e lançamento removido", () => {
    const txs = [
      tx("a", "2026-03-12", 150000n, "PIX", "transfer_internal"),
      tx("b", "2026-03-12", 150000n, "ESTORNO", "refund"),
      tx("c", "2026-03-12", 150000n, "PAGAMENTO", "income", "card"),
      { ...tx("d", "2026-03-12", 150000n, "PIX"), removedAt: "2026-03-13" },
    ];
    expect(settleReceivables([rec({})], txs, accounts)[0]!.paidAt).toBeUndefined();
  });

  it("baixa manual vale sem transação", () => {
    const out = settleReceivables([rec({ paidManual: "2026-03-18" })], [], accounts);
    expect(out[0]).toMatchObject({ paidAt: "2026-03-18", paidTxId: undefined });
  });

  it("só as em aberto e dentro do horizonte entram na projeção, como incertas", () => {
    const list = [rec({ id: "a", due: "2026-04-10" }), rec({ id: "b", due: "2026-03-01" }), rec({ id: "c", due: "2026-04-11", paidAt: "2026-03-30" })];
    expect(receivableScheduled(list, "2026-03-31", "2026-06-29")).toEqual([
      { id: "receber:a", date: "2026-04-10", amount: 150000n, label: "A receber: Site", certain: false },
    ]);
  });

  it("salário de 6.000 dá baixa na conta registrada; Pix entre contas próprias não", async () => {
    const db = await synced();
    await run(db, "/api/receivables", { name: "Salário de março", amount: "600000", due: "2026-03-05", payer: "salario", today: "2026-03-04" });
    await run(db, "/api/receivables", { name: "Pix de 300", amount: "30000", due: "2026-04-10", payer: "", today: "2026-03-01" });
    const d = buildDashboard(await loadLedgerData(db, NOW));
    const sal = d.receivables.find((r) => r.name === "Salário de março")!;
    const pix = d.receivables.find((r) => r.name === "Pix de 300")!;
    expect(sal.paidTxId).toMatch(/cc-sal-2$/);
    expect(pix.paidAt).toBeUndefined();
    // Em aberto com data no horizonte: no realista sim, no conservador não.
    expect(d.built.input.scheduled.some((s) => s.id === `receber:${pix.id}` && !s.certain)).toBe(true);
    expect(d.scenarios.realistic.days.at(-1)!.balance - d.scenarios.conservative.days.at(-1)!.balance).toBeGreaterThan(0n);

    // Baixa à mão e desfazer.
    await run(db, "/api/receivables", { id: pix.id, paid: "2026-03-31" });
    expect(buildDashboard(await loadLedgerData(db, NOW)).receivables.find((r) => r.id === pix.id)!.paidAt).toBe("2026-03-31");
    await run(db, "/api/receivables", { id: pix.id, paid: null });
    expect(buildDashboard(await loadLedgerData(db, NOW)).receivables.find((r) => r.id === pix.id)!.paidAt).toBeUndefined();

    // Editar mantém o dia do registro.
    await run(db, "/api/receivables", { id: pix.id, name: "Pix de 300", amount: "30000", due: "2026-04-20", payer: "", today: "2026-03-31" });
    const edited = (await loadLedgerData(db, NOW)).receivables!.find((r) => r.id === pix.id)!;
    expect(edited).toMatchObject({ due: "2026-04-20", createdAt: "2026-03-01" });

    await run(db, "/api/receivables", { id: pix.id, remove: true });
    expect((await loadLedgerData(db, NOW)).receivables).toHaveLength(1);
    await db.close();
  });

  it("avisa a baixa automática e o atraso, uma vez cada", async () => {
    const db = await synced();
    const base = buildDashboard(await loadLedgerData(db, NOW));
    await db.close();
    const d = {
      ...base,
      receivables: [
        { ...rec({ id: "p", name: "Site pago" }), paidTxId: "t", paidAt: "2026-03-30" },
        rec({ id: "l", name: "Site atrasado", due: "2026-03-28" }),
        rec({ id: "o", name: "Atrasado faz tempo", due: "2026-03-01" }),
      ],
    };
    const prefs = { ...DEFAULT_PUSH_PREFS, gastos: false, resumo: false };
    const r = planNotes(d, prefs, { seen: [] }, 10, NOW);
    expect(r.notes.filter((n) => n.title.includes("Site") || n.title.includes("Atrasado")).map((n) => n.title)).toEqual(["Recebido: Site pago", "Não chegou: Site atrasado"]);
    expect(planNotes(d, prefs, r.state, 11, NOW).notes.filter((n) => n.title.includes("Site"))).toEqual([]);
  });

  it("valida os campos", () => {
    expect(mutationFor("/api/receivables", { name: "X", amount: "100" })).toHaveProperty("error");
  });
});

describe("bens que perdem valor", async () => {
  const { depreciated, STALE_MANUAL_DAYS } = await import("../src/ledger/manual.js");

  it("perde a taxa por ano, composta, e nada sem taxa", () => {
    expect(Number(depreciated(1000000n, 10, "2025-12-06", "2026-12-06")) / 900000).toBeCloseTo(1, 3);
    expect(Number(depreciated(1000000n, 10, "2024-12-06", "2026-12-06")) / 810000).toBeCloseTo(1, 3);
    expect(depreciated(1000000n, 0, "2020-01-01", "2026-12-06")).toBe(1000000n);
    expect(depreciated(1000000n, undefined, "2020-01-01", "2026-12-06")).toBe(1000000n);
  });

  it("entra no patrimônio pelo valor de hoje e pede conferência depois de 6 meses", async () => {
    const db = await synced();
    await run(db, "/api/manual", { name: "Fiesta 2013", side: "asset", value: "3000000", depreciation: 10 });
    const id = (await loadLedgerData(db, NOW)).manual![0]!.id;
    // Volta a data do valor informado em um ano.
    await db.query("UPDATE manual_entry SET updated_at = now() - interval '366 days' WHERE id = $1", [id]);
    const later = new Date(Date.now());
    const d = buildDashboard(await loadLedgerData(db, later));
    const m = d.data.manual![0]!;
    expect(m.depreciation).toBe(10);
    expect(Number(m.current) / 2700000).toBeCloseTo(1, 2);
    expect(m.stale).toBe(true);
    expect(STALE_MANUAL_DAYS).toBe(180);

    const prefs = { ...DEFAULT_PUSH_PREFS, gastos: false, resumo: false };
    const r = planNotes(d, prefs, { seen: [] }, 10, later);
    expect(r.notes.filter((n) => n.title === "Confira o valor de Fiesta 2013")).toHaveLength(1);
    expect(planNotes(d, prefs, r.state, 11, later).notes.some((n) => n.title.startsWith("Confira o valor"))).toBe(false);

    // Salvar de novo zera a contagem.
    await run(db, "/api/manual", { id, name: "Fiesta 2013", side: "asset", value: "2700000", depreciation: 10 });
    expect((await loadLedgerData(db, later)).manual![0]!.stale).toBe(false);
    await expect(run(db, "/api/manual", { id, name: "X", side: "asset", value: "100", depreciation: 80 })).rejects.toThrow(/entre 0 e 50/);
    // Dívida não deprecia.
    await run(db, "/api/manual", { name: "Dívida", side: "liability", value: "100000", depreciation: 10 });
    expect((await loadLedgerData(db, later)).manual!.find((x) => x.name === "Dívida")!.depreciation).toBeUndefined();
    await db.close();
  });
});
