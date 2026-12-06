import { describe, expect, it } from "vitest";
import { spendEntries, tagTotals } from "../src/engines/analysis.js";
import { billTimeline, budgetStatus, goalPlan, goalScheduled, subscriptions, weeklySummary } from "../src/engines/plans.js";
import type { Recurrence } from "../src/engines/recurrence.js";
import type { Tx, TxKind } from "../src/domain/types.js";

let n = 0;
const tx = (date: string, amount: bigint, kind: TxKind = "expense", categoryId = "mercado", extra: Partial<Tx> = {}): Tx => ({
  id: `t${++n}`,
  accountId: "a",
  externalId: `e${n}`,
  date,
  amount,
  description: "LOJA",
  kind,
  categoryId,
  ...extra,
});

describe("divisão e etiquetas", () => {
  it("divide a compra e o estorno na mesma proporção", () => {
    const buy = tx("2026-12-01", -10000n);
    const back = tx("2026-12-03", 1000n, "refund", "mercado", { refundOfId: buy.id });
    const e = spendEntries([buy, back], () => "Loja", {
      splits: {
        [buy.id]: [
          { category: "mercado", amount: 7000n },
          { category: "casa", amount: 3000n },
        ],
      },
      tagsOf: (t) => (t.id === buy.id ? ["viagem"] : []),
    });
    const by = (c: string) => e.filter((x) => x.category === c).reduce((s, x) => s + x.value, 0n);
    expect(by("mercado")).toBe(7000n - 700n);
    expect(by("casa")).toBe(3000n - 300n);
    expect(e.every((x) => x.tags.includes("viagem"))).toBe(true);
    expect(tagTotals(e, "2026-12-01", "2026-12-31")).toMatchObject([{ tag: "viagem", total: 9000n, count: 1 }]);
  });
});

describe("limites", () => {
  it("leva a sobra e o estouro para o mês seguinte e avisa no ritmo", () => {
    const e = spendEntries([tx("2026-10-10", -40000n), tx("2026-11-10", -70000n), tx("2026-12-02", -30000n)], () => "x");
    const [s] = budgetStatus(e, [{ category: "mercado", limit: 60000n, rollover: true, since: "2026-10" }], "2026-12", "2026-12-05");
    expect(s!.carried).toBe(20000n - 10000n);
    expect(s!.available).toBe(70000n);
    expect(s!.left).toBe(40000n);
    expect(s!.state).toBe("attention");
    const [flat] = budgetStatus(e, [{ category: "mercado", limit: 60000n, rollover: false, since: "2026-10" }], "2026-11", "2026-12-05");
    expect(flat!.state).toBe("over");
  });
});

describe("metas", () => {
  it("calcula o mensal e agenda no dia 1", () => {
    const g = { id: "g1", name: "Moto", target: 1200000n, saved: 200000n, due: "2027-06-30" };
    const p = goalPlan(g, "2026-12-05");
    expect(p.monthsLeft).toBe(6);
    expect(p.monthly).toBe(166667n);
    const s = goalScheduled([g], "2026-12-05", "2027-02-15");
    expect(s.map((x) => x.date)).toEqual(["2027-01-01", "2027-02-01"]);
    expect(s[0]!.amount).toBe(-166667n);
  });
});

describe("assinaturas", () => {
  it("marca aumento de preço e a que parou", () => {
    const a = tx("2026-09-10", -2990n),
      b = tx("2026-10-10", -2990n),
      c = tx("2026-11-10", -3490n);
    const rec = (key: string, ids: string[], next: string): Recurrence => ({
      key,
      accountId: "a",
      label: key,
      kind: "expense",
      period: "monthly",
      expected: -2990n,
      lastDate: "2026-11-10",
      nextDate: next,
      occurrences: 3,
      confidence: 1,
      txIds: ids,
    });
    const [s, stopped] = subscriptions([rec("stream", [a.id, b.id, c.id], "2026-12-10"), rec("velha", [a.id, b.id], "2026-08-10")], [a, b, c], "2026-12-05");
    expect(s!.increase).toEqual({ from: 2990n, to: 3490n, since: "2026-11-10" });
    expect(s!.yearly).toBe(3490n * 12n);
    expect(stopped!.active).toBe(false);
  });
});

describe("faturas", () => {
  it("monta a linha do tempo e alerta acima da média", () => {
    const bills = ["2026-08-10", "2026-09-10", "2026-10-10", "2026-11-10"].map((d, i) => ({
      id: `b${i}`,
      accountId: "c",
      closingDate: null,
      dueDate: d,
      total: 100000n,
      paidAt: d,
    }));
    const t = billTimeline(
      "c",
      bills,
      { nextDueDate: "2026-12-10", unbilled: 110000n },
      [
        { id: "i1", date: "2026-12-10", amount: -20000n, label: "TV 2/10", certain: true, accountId: "c" },
        { id: "i2", date: "2027-01-10", amount: -20000n, label: "TV 3/10", certain: true, accountId: "c" },
      ],
      "2026-12-05",
      3,
    );
    expect(t.months.map((m) => [m.dueDate, m.total])).toEqual([
      ["2026-12-10", 130000n],
      ["2027-01-10", 20000n],
      ["2027-02-10", 0n],
    ]);
    expect(t.average).toBe(100000n);
    expect(t.alert?.overBy).toBe(30000n);
  });
});

describe("resumo da semana", () => {
  it("soma 7 dias, compara e lista o que vence", () => {
    const e = spendEntries([tx("2026-11-29", -5000n), tx("2026-12-04", -8000n, "expense", "restaurantes"), tx("2026-11-25", -2000n)], () => "x");
    const w = weeklySummary(e, "2026-12-05", [{ id: "s", date: "2026-12-08", amount: -9900n, label: "Internet", certain: true }]);
    expect(w.total).toBe(13000n);
    expect(w.previous).toBe(2000n);
    expect(w.top).toEqual({ category: "restaurantes", total: 8000n });
    expect(w.upcomingTotal).toBe(9900n);
  });
});
