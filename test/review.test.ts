import { describe, expect, it } from "vitest";
import { buildDemoData } from "../src/demo/dataset.js";
import { buildDashboard, type Dashboard } from "../src/demo/pipeline.js";
import { spendEntries } from "../src/engines/analysis.js";
import { weeklyReview, weekKey } from "../src/engines/review.js";
import { planNotes } from "../src/notify/plan.js";
import { DEFAULT_PUSH_PREFS } from "../src/notify/store.js";

const NOW = new Date("2026-12-06T21:30:00Z"); // domingo, 18h30 em Brasília
const entriesOf = (d: Dashboard) => spendEntries(d.txs, (t) => t.description, {});

describe("revisão da semana", () => {
  const base = buildDashboard(buildDemoData("2026-12-06"));

  it("junta o que pede decisão: revisar, conta atrasada, assinatura que subiu, meta atrasada", () => {
    const sub = base.subscriptions.find((s) => s.active)!;
    const d: Dashboard = {
      ...base,
      pending: [{ id: "x", title: "Pix ambíguo", detail: "Qual foi para você?" }],
      receivables: [
        { id: "r1", name: "Site", amount: 150000n, due: "2026-12-01", payer: "", createdAt: "2026-11-20" },
        { id: "r2", name: "Ainda no prazo", amount: 1000n, due: "2026-12-20", payer: "", createdAt: "2026-11-20" },
      ],
      subscriptions: [{ ...sub, increase: { from: 3990n, to: 4490n, since: "2026-11-25" } }],
      data: { ...base.data, goals: [{ id: "g", name: "Moto", target: 1000000n, saved: 0n, due: "2026-11-30" }] },
    };
    const r = weeklyReview(d, entriesOf(d), NOW);
    const kinds = r.items.map((i) => i.kind);
    expect(kinds).toContain("revisar");
    expect(kinds).toContain("receber");
    expect(kinds).toContain("assinatura");
    expect(kinds).toContain("meta");
    expect(r.items.find((i) => i.kind === "receber")!.title).toBe("Não chegou: Site");
    expect(r.items.filter((i) => i.kind === "receber")).toHaveLength(1);
    expect(r.items.find((i) => i.kind === "assinatura")!.value).toBe(500n);
    expect(r.week.to).toBe(d.data.dataAsOf < d.data.today ? d.data.dataAsOf : d.data.today);
    expect(r.topCategories.length).toBeLessThanOrEqual(3);
  });

  it("semana começa na segunda", () => {
    expect(weekKey("2026-12-06")).toBe("2026-11-30"); // domingo
    expect(weekKey("2026-12-07")).toBe("2026-12-07"); // segunda
  });

  it("avisa no domingo depois das 18h, uma vez por semana", () => {
    const prefs = { ...DEFAULT_PUSH_PREFS, gastos: false, alertas: false };
    const state = { seen: [], daily: "2026-12-06" };
    const early = planNotes(base, prefs, state, 17, NOW);
    expect(early.notes.some((n) => n.url === "./#revisao")).toBe(false);
    const r = planNotes(base, prefs, state, 18, NOW);
    expect(r.notes.filter((n) => n.url === "./#revisao")).toHaveLength(1);
    expect(planNotes(base, prefs, r.state, 19, NOW).notes.some((n) => n.url === "./#revisao")).toBe(false);
    // Segunda não avisa.
    const monday = buildDashboard(buildDemoData("2026-12-07"));
    expect(planNotes(monday, prefs, { seen: [], daily: "2026-12-07" }, 19, new Date("2026-12-07T22:00:00Z")).notes.some((n) => n.url === "./#revisao")).toBe(false);
  });
});
