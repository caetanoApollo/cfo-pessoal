import { describe, expect, it } from "vitest";
import { calibrationFrom, forecastVariable, livreParaDecidir, project, recentDailyMean, type ProjectionInput, type ScheduledItem } from "../src/engines/projection.js";
import { compareCashVsInstallments, simulate } from "../src/engines/simulator.js";
import { parseCents } from "../src/domain/money.js";

const c = parseCents;
const flat = (n: number, v: string) => Array.from({ length: n }, () => c(v));
const item = (id: string, date: string, amount: string, certain = true): ScheduledItem => ({ id, date, amount: c(amount), label: id, certain });

const base: ProjectionInput = {
  today: "2026-06-01",
  liquidBalance: c("10000"),
  reserve: c("1000"),
  scheduled: [item("conta", "2026-06-06", "-2000"), item("salario", "2026-06-21", "4000")],
  variableHistory: flat(200, "100"),
  horizonDays: 30,
};

describe("projeção", () => {
  it("Livre = menor ponto da projeção menos a reserva, com decomposição", () => {
    const p = livreParaDecidir(base);
    expect(p.variableMethod).toBe("rolling");
    expect(p.variableTotal).toBe(c("3000")); // 30 dias a 100
    expect(p.obligations).toBe(c("2000"));
    expect(p.confirmedIncome).toBe(c("4000"));
    expect(p.lowest.date).toBe("2026-06-20"); // véspera do salário
    expect(p.lowest.balance).toBe(c("10000") - c("2000") - c("1900")); // 19 dias de gasto variável
    expect(p.free).toBe(c("6100") - c("1000"));
  });

  it("sem receita no horizonte, Livre = saldo − reserva − obrigações − variável", () => {
    const p = livreParaDecidir({ ...base, scheduled: [item("conta", "2026-06-06", "-2000")] });
    expect(p.free).toBe(c("10000") - c("1000") - c("2000") - c("3000"));
  });

  it("cenários usam percentis diferentes e o conservador exclui receita incerta", () => {
    const hist = Array.from({ length: 200 }, (_, i) => c(String(50 + (i % 7) * 20)));
    const input: ProjectionInput = { ...base, variableHistory: hist, scheduled: [item("freela", "2026-06-10", "3000", false)] };
    const cons = project(input, "conservative");
    const real = project(input, "realistic");
    const opt = project(input, "optimistic");
    expect(cons.variableTotal >= real.variableTotal).toBe(true);
    expect(real.variableTotal >= opt.variableTotal).toBe(true);
    expect(cons.confirmedIncome).toBe(0n);
    expect(cons.days.at(-1)!.balance < real.days.at(-1)!.balance).toBe(true);
  });

  it("recusa histórico curto demais e sinaliza média quando faltam janelas", () => {
    expect(() => forecastVariable(flat(10, "50"), 30, 0.8)).toThrow(/insuficiente/);
    const f = forecastVariable(flat(40, "50"), 30, 0.8);
    expect(f.method).toBe("mean_fallback");
    expect(f.total).toBe(c("1500"));
  });

  it("itens com data passada ou fora do horizonte não entram", () => {
    const p = livreParaDecidir({ ...base, scheduled: [item("velha", "2026-05-20", "-9000"), item("longe", "2026-09-01", "-9000")] });
    expect(p.obligations).toBe(0n);
  });
});

describe("simulador", () => {
  it("compra que cabe mantém a recomendação ok", () => {
    const v = simulate(base, [{ kind: "one_off", label: "Fone", date: "2026-06-03", amount: c("1000") }]);
    expect(v.reserveViolated).toBe(false);
    expect(v.recommendation).toBe("ok");
    expect(v.freeBefore - v.freeAfter).toBe(c("1000"));
  });

  it("compra que viola a reserva recomenda aguardar, só por regra objetiva", () => {
    const v = simulate(base, [{ kind: "one_off", label: "Notebook", date: "2026-06-03", amount: c("5000") }]);
    expect(v.reserveViolated).toBe(true);
    expect(v.recommendation).toBe("aguardar");
    expect(v.shortfall).toBeGreaterThan(0n);
  });

  it("acha o menor adiamento que resolve quando a renda chega depois", () => {
    const tight: ProjectionInput = {
      today: "2026-06-01",
      liquidBalance: c("3000"),
      reserve: c("500"),
      scheduled: [item("aluguel", "2026-06-06", "-1500"), item("salario", "2026-06-21", "4000")],
      variableHistory: flat(200, "0"),
      horizonDays: 30,
    };
    const v = simulate(tight, [{ kind: "one_off", label: "Cama", date: "2026-06-04", amount: c("2000") }]);
    expect(v.recommendation).toBe("aguardar");
    expect(v.earliestSafeDelayDays).toBe(17); // compra passa para 21/06, dia do salário
  });

  it("parcelado distribui no tempo e compara com à vista, com custo dos juros", () => {
    const r = compareCashVsInstallments(base, "Sofá", "2026-06-10", c("3000"), c("350"), 10);
    expect(r.extraCostOfInstallments).toBe(c("500"));
    expect(r.installments.after.obligations - r.installments.before.obligations).toBe(c("350") * 3n); // jun, jul, ago em 90 dias
    expect(r.cash.freeAfter < r.installments.freeAfter).toBe(true); // à vista pesa mais no curto prazo
  });

  it("converte custo em dias de renda líquida", () => {
    const v = simulate(base, [{ kind: "one_off", label: "X", date: "2026-06-03", amount: c("1000") }], { monthlyNetIncome: c("5000") });
    expect(v.incomeDays).toBe(6);
  });

  it("recusa custo não positivo", () => {
    expect(() => simulate(base, [{ kind: "one_off", label: "X", date: "2026-06-03", amount: 0n }])).toThrow();
  });
});

describe("sazonalidade e margem de erro", async () => {
  const { seasonalFactor, backtestVariable, project } = await import("../src/engines/projection.js");
  const flat = (n: number, v = 10000n) => Array.from({ length: n }, () => v);

  it("sem um ano e um mês de histórico não ajusta, e período barato não baixa a previsão", () => {
    expect(seasonalFactor(flat(380), 30)).toBeNull();
    const h = flat(400);
    for (let i = 35; i < 65; i++) h[i] = 0n;
    expect(seasonalFactor(h, 30)).toBe(1);
  });

  it("o mesmo período do ano passado mais caro sobe a previsão, com teto", () => {
    const h = flat(400);
    for (let i = 400 - 365; i < 400 - 365 + 30; i++) h[i] = 20000n; // dezembro passado custou o dobro
    const f = seasonalFactor(h, 30)!;
    expect(f).toBe(1.5);
    const input = { today: "2026-12-06", liquidBalance: 0n, reserve: 0n, scheduled: [], variableHistory: h, horizonDays: 30 };
    // 30 dias a R$ 100 por dia, vezes 1,5; a média ponderada traz um resto mínimo do mês caro.
    expect(Number(project(input, "realistic").variableTotal) / 450000).toBeCloseTo(1, 2);
  });

  it("confere a previsão em datas passadas", () => {
    const c = backtestVariable(flat(120), 30)!;
    expect(c.samples).toBeGreaterThanOrEqual(4);
    expect(c.inBand).toBe(c.samples);
    expect(c.low).toBeCloseTo(1);
    expect(c.high).toBeCloseTo(1);
    expect(backtestVariable(flat(40), 30)).toBeNull();
  });
});

describe("previsão com peso nos dias recentes e correção pelos erros passados", () => {
  // Gasto que sobe 0,5% ao dia: a média simples fica sempre atrás.
  const rising = Array.from({ length: 365 }, (_, i) => BigInt(Math.round(5000 * Math.pow(1.005, i))));

  it("dias recentes pesam mais: com o gasto subindo, a média ponderada fica acima da simples", () => {
    const simple = Number(rising.reduce((a, b) => a + b, 0n)) / rising.length;
    expect(recentDailyMean(rising)).toBeGreaterThan(simple);
    expect(recentDailyMean([100n, 100n, 100n])).toBeCloseTo(100);
  });

  it("aprende quanto errou e corrige o realista para perto do que aconteceu", () => {
    const history = rising.slice(0, 275);
    const ratios = calibrationFrom(history, 90, 180)!;
    expect(ratios.length).toBeGreaterThanOrEqual(6);
    // Errou sempre para baixo, então todos os erros são maiores que 1.
    expect(ratios[0]!).toBeGreaterThan(1);
    const base = { today: "2026-12-06", liquidBalance: 0n, reserve: 0n, scheduled: [], variableHistory: history.slice(-180), horizonDays: 90 } satisfies ProjectionInput;
    const actual = Number(rising.slice(275).reduce((a, b) => a + b, 0n));
    const raw = Number(project(base, "realistic").variableTotal);
    const fixed = Number(project({ ...base, calibration: ratios }, "realistic").variableTotal);
    expect(Math.abs(fixed - actual)).toBeLessThan(Math.abs(raw - actual));
    expect(project({ ...base, calibration: ratios }, "realistic").calibrated).toBeGreaterThan(1);
  });

  it("no conservador e no Livre a correção nunca baixa a previsão", () => {
    const history = rising.slice(0, 275).map((v) => v);
    const base = { today: "2026-12-06", liquidBalance: 0n, reserve: 0n, scheduled: [], variableHistory: history.slice(-180), horizonDays: 90 } satisfies ProjectionInput;
    const low = Array.from({ length: 10 }, () => 0.8); // passado em que se gastou menos que o previsto
    expect(project({ ...base, calibration: low }, "conservative").variableTotal).toBe(project(base, "conservative").variableTotal);
    expect(livreParaDecidir({ ...base, calibration: low }).variableTotal).toBe(livreParaDecidir(base).variableTotal);
    expect(project({ ...base, calibration: low }, "realistic").variableTotal < project(base, "realistic").variableTotal).toBe(true);
  });

  it("com poucas conferências não corrige", () => {
    expect(calibrationFrom(rising.slice(0, 130), 90, 180)).toBeNull();
  });
});
