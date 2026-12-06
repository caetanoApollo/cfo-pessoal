import { describe, expect, it } from "vitest";
import { openDb } from "../src/db/db.js";
import { PluggyClient, normalizeInvestment } from "../src/ingest/pluggy.js";
import { runSync } from "../src/ingest/job.js";
import { loadLedgerData } from "../src/data/load.js";
import { buildDashboard } from "../src/demo/pipeline.js";
import { classOf, portfolio, portfolioText, profitOf, rateLabel, type Investment } from "../src/engines/investments.js";
import { formatBRL } from "../src/domain/money.js";
import { fakeFetch, initialState } from "./fake-pluggy.js";

const base: Investment = {
  id: "x", itemId: "i", institution: "Banco", name: "X", code: null, isin: null, type: "FIXED_INCOME", subtype: "CDB",
  balance: 100000n, gross: null, invested: null, profit: null, withdrawable: null, taxes: null, quantity: null, unitValue: null,
  date: null, dueDate: null, issueDate: null, rate: null, rateType: null, fixedAnnualRate: null, issuer: null,
  lastMonthRate: null, lastTwelveMonthsRate: null, annualRate: null, status: "ACTIVE",
};
const inv = (o: Partial<Investment>): Investment => ({ ...base, ...o });

describe("carteira", () => {
  it("texto da taxa segue a convenção da Pluggy", () => {
    expect(rateLabel({ rate: 100, rateType: "CDI", fixedAnnualRate: null })).toBe("100% do CDI");
    expect(rateLabel({ rate: 110, rateType: "CDI", fixedAnnualRate: null })).toBe("110% do CDI");
    expect(rateLabel({ rate: 100, rateType: "IPCA", fixedAnnualRate: 6 })).toBe("IPCA + 6%");
    expect(rateLabel({ rate: null, rateType: null, fixedAnnualRate: 12.5 })).toBe("Pré 12,5% a.a.");
    expect(rateLabel({ rate: null, rateType: null, fixedAnnualRate: null })).toBeNull();
  });

  it("classes, FII e Tesouro separados", () => {
    expect(classOf({ type: "EQUITY", subtype: "REAL_ESTATE_FUND" })).toBe("reits");
    expect(classOf({ type: "FIXED_INCOME", subtype: "TREASURY" })).toBe("treasury");
    expect(classOf({ type: "EQUITY", subtype: "STOCK" })).toBe("stocks");
    expect(classOf({ type: "SECURITY", subtype: "VGBL" })).toBe("pension");
  });

  it("lucro informado tem prioridade; sem ele, estima pelo aplicado", () => {
    expect(profitOf(inv({ invested: 80000n, profit: 15000n }))).toEqual({ value: 15000n, estimated: false, pct: 18.75 });
    expect(profitOf(inv({ invested: 80000n }))).toEqual({ value: 20000n, estimated: true, pct: 25 });
    expect(profitOf(inv({}))).toBeNull();
  });

  it("agrupa, soma, ignora resgatadas e lista vencimentos de 12 meses", () => {
    const p = portfolio(
      [
        inv({ id: "a", balance: 300000n, invested: 250000n, dueDate: "2027-03-01", withdrawable: 300000n }),
        inv({ id: "b", type: "EQUITY", subtype: "STOCK", balance: 100000n }),
        inv({ id: "c", balance: 0n, status: "TOTAL_WITHDRAWAL" }),
        inv({ id: "d", balance: 100000n, dueDate: "2029-01-01" }),
      ],
      "2026-12-06",
    );
    expect(p.total).toBe(500000n);
    expect(p.count).toBe(3);
    expect(p.classes.map((c) => [c.cls, c.share])).toEqual([
      ["fixed", 0.8],
      ["stocks", 0.2],
    ]);
    expect(p.invested).toBe(250000n);
    expect(p.profit).toBe(50000n);
    expect(p.profitCoverage).toBe(0.6);
    expect(p.maturities.map((m) => m.inv.id)).toEqual(["a"]);
    expect(p.largest?.share).toBe(0.6);
    expect(portfolioText(p, formatBRL)).toContain("Renda fixa");
  });

  it("normaliza os campos da Pluggy", () => {
    const n = normalizeInvestment(
      { id: "1", itemId: "it", type: "FIXED_INCOME", subtype: "CDB", name: " CDB  X ", code: null, balance: 1050.5, amount: 1080, amountOriginal: 1000, taxes: 20, taxes2: 9.5, rate: 102, rateType: "CDI", dueDate: "2027-05-10T00:00:00.000Z" },
      "Sicredi",
    );
    expect(n).toMatchObject({ name: "CDB X", balance: 105050n, gross: 108000n, invested: 100000n, taxes: 2950n, profit: null, dueDate: "2027-05-10", institution: "Sicredi" });
  });

  it("o sync grava cada aplicação e a tela recebe a lista e a evolução", async () => {
    const db = await openDb();
    const client = new PluggyClient("id", "secret", { fetch: fakeFetch(initialState()), sleep: async () => {} });
    const now = new Date("2026-03-31T15:00:00-03:00");
    await runSync({ db, client, itemIds: ["item-sic", "item-nu"], now });
    const data = await loadLedgerData(db, now);
    expect(data.investments!.map((i) => i.name)).toEqual(["CDB 110%"]);
    expect(data.investments![0]!.balance).toBe(1500025n);
    expect(data.investmentHistory).toEqual([{ date: "2026-03-31", total: 1500025n }]);
    expect(buildDashboard(data).data.investments).toHaveLength(1);
    await db.close();
  });

  it("valor aplicado informado por você vale sobre o do banco e pode voltar", async () => {
    const { mutationFor } = await import("../src/server/mutations.js");
    const { costKey } = await import("../src/ledger/investmentsStore.js");
    const db = await openDb();
    const client = new PluggyClient("id", "secret", { fetch: fakeFetch(initialState()), sleep: async () => {} });
    const now = new Date("2026-03-31T15:00:00-03:00");
    await runSync({ db, client, itemIds: ["item-sic", "item-nu"], now });
    const inv = (await loadLedgerData(db, now)).investments![0]!;
    expect("error" in (mutationFor("/api/investments/cost", { key: costKey(inv), amount: "12,50" }) as object)).toBe(true);
    await (mutationFor("/api/investments/cost", { key: costKey(inv), amount: "1400000" }) as (d: typeof db) => Promise<unknown>)(db);
    const after = (await loadLedgerData(db, now)).investments![0]!;
    expect(after).toMatchObject({ invested: 1400000n, investedManual: true, profit: null });
    expect(profitOf(after)).toMatchObject({ value: 100025n, estimated: true });
    await (mutationFor("/api/investments/cost", { key: costKey(inv), amount: null }) as (d: typeof db) => Promise<unknown>)(db);
    expect((await loadLedgerData(db, now)).investments![0]!.investedManual).toBeUndefined();
    await db.close();
  });
});
