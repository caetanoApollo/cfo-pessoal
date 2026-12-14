import { describe, expect, it } from "vitest";
import { buildDemoData } from "../src/demo/dataset.js";
import { buildDashboard } from "../src/demo/pipeline.js";
import { widgetSummary } from "../src/widget/summary.js";

const NOW = new Date("2026-12-06T15:00:00Z");

describe("resumo do widget", () => {
  const d = buildDashboard(buildDemoData("2026-12-06"));
  const r = widgetSummary(d, NOW);

  it("tem só os campos de gasto, nada de saldo, patrimônio, renda ou investimento", () => {
    expect(Object.keys(r).sort()).toEqual(["categorias", "dados", "dias", "feito", "hoje", "limites", "mes", "proxima", "revisar", "v"]);
    const text = JSON.stringify(r).toLowerCase();
    for (const banned of ["saldo", "balance", "patrimonio", "networth", "renda", "income", "invest"]) expect(text).not.toContain(banned);
  });

  it("não leva texto de extrato: a próxima conta é nomeada pelo tipo", () => {
    const labels = ["Fatura do cartão", "Guardar para meta", "Conta do mês", "Parcela", "Conta agendada"];
    if (r.proxima) {
      expect(labels).toContain(r.proxima.nome);
      expect(r.proxima.valor).toBeGreaterThanOrEqual(50);
      expect(r.proxima.data >= r.hoje.data).toBe(true);
    }
    const descriptions = new Set(d.txs.map((t) => t.description.toLowerCase()));
    for (const c of r.categorias) expect(descriptions.has(c.nome.toLowerCase())).toBe(false);
  });

  it("valores em reais, coerentes com o painel", () => {
    expect(r.v).toBe(1);
    expect(r.hoje.data).toBe("2026-12-06");
    expect(r.hoje.pode).toBe(Number(d.daily.leftToday) / 100);
    expect(r.dias.length).toBe(d.daily.lastDays.length);
    expect(r.categorias.length).toBeLessThanOrEqual(4);
    for (let i = 1; i < r.categorias.length; i++) expect(r.categorias[i - 1]!.valor).toBeGreaterThanOrEqual(r.categorias[i]!.valor);
    expect(r.mes.mes).toBe("2026-12");
    expect(typeof r.revisar).toBe("number");
    if (r.limites) expect(r.limites.resta).toBeCloseTo(r.limites.total - r.limites.gasto, 2);
  });
});
