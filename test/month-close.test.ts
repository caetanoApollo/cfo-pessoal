import { describe, expect, it } from "vitest";
import { buildDemoData } from "../src/demo/dataset.js";
import { buildDashboard } from "../src/demo/pipeline.js";
import { closedMonths, lastClosedMonth, monthClose } from "../src/engines/monthClose.js";
import { badgeCount, planNotes } from "../src/notify/plan.js";
import { DEFAULT_PUSH_PREFS } from "../src/notify/store.js";

describe("fechamento do mês", () => {
  const d = buildDashboard(buildDemoData("2026-12-02"));

  it("resume o mês fechado com os mesmos números do painel", () => {
    expect(lastClosedMonth("2026-12-02")).toBe("2026-11");
    expect(closedMonths(d)[0]).toBe("2026-11");
    const c = monthClose(d, "2026-11")!;
    const m = d.months.find((x) => x.month === "2026-11")!;
    expect([c.income, c.spent, c.net]).toEqual([m.income, m.spent, m.net]);
    expect(c.biggest.length).toBeGreaterThan(0);
    expect(c.biggest.every((b, i, a) => i === 0 || a[i - 1]!.value >= b.value)).toBe(true);
    expect(c.avg3Spent).not.toBeNull();
    expect(monthClose(d, "1999-01")).toBeNull();
  });

  it("avisa no começo do mês, uma vez, e não no meio do mês", () => {
    const prefs = { ...DEFAULT_PUSH_PREFS, gastos: false, alertas: false };
    const r = planNotes(d, prefs, { seen: [], daily: d.data.today }, 9, new Date("2026-12-02T12:00:00Z"));
    expect(r.notes.map((n) => [n.tag, n.url])).toEqual([["cfo-fechamento", "./#fechamento?mes=2026-11"]]);
    expect(r.notes[0]!.title).toBe("Novembro fechou");
    expect(planNotes(d, prefs, { ...r.state, daily: d.data.today }, 10).notes).toEqual([]);
    const mid = buildDashboard(buildDemoData("2026-12-10"));
    const later = planNotes(mid, prefs, { seen: [], daily: mid.data.today }, 9);
    expect(later.notes).toEqual([]);
    expect(later.state.closed).toBe("2026-11");
  });

  it("contador do ícone soma o que está para revisar", () => {
    expect(badgeCount(d)).toBe(d.pending.length);
  });
});
