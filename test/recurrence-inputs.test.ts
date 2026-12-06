import { describe, expect, it } from "vitest";
import { cashRecurrences, detectRecurrences, expandRecurrences } from "../src/engines/recurrence.js";
import { buildProjectionInput } from "../src/engines/inputs.js";
import { reconcile } from "../src/ledger/reconcile.js";
import { monthTotals } from "../src/ledger/metrics.js";
import { parseCents } from "../src/domain/money.js";
import { buildDemoData } from "../src/demo/dataset.js";
import { buildDashboard } from "../src/demo/pipeline.js";
import { accounts, tx } from "./helpers.js";

const c = parseCents;

describe("recorrências", () => {
  it("detecta mensal com valor variando dentro de ±10%", () => {
    const t = ["2026-01-15", "2026-02-14", "2026-03-16", "2026-04-15"].map((d, i) =>
      tx("cc", d, ["-200", "-210", "-195", "-205"][i]!, "CELESC ENERGIA", { kind: "expense" }),
    );
    const [r] = detectRecurrences(t);
    expect(r!.period).toBe("monthly");
    expect(r!.nextDate).toBe("2026-05-15");
    expect(r!.accountId).toBe("cc");
    expect(r!.expected).toBe(c("-202.50"));
  });

  it("ignora intervalos irregulares, poucas ocorrências e parcelas", () => {
    const irregular = ["2026-01-01", "2026-01-09", "2026-02-20", "2026-02-22"].map((d) => tx("card", d, "-50", "LOJA", { kind: "expense" }));
    const two = ["2026-01-05", "2026-02-05"].map((d) => tx("cc", d, "-99", "CURSO", { kind: "expense" }));
    const inst = ["2026-01-10", "2026-02-10", "2026-03-10"].map((d, i) =>
      tx("card", d, "-300", `TV ${i + 1}/10`, { kind: "expense", installmentNumber: i + 1, installmentTotal: 10 }),
    );
    expect(detectRecurrences([...irregular, ...two, ...inst])).toHaveLength(0);
  });

  it("agenda despesa atrasada para hoje e receita só é certa se confirmada", () => {
    const rent = ["2026-01-10", "2026-02-10", "2026-03-10"].map((d) => tx("cc", d, "-1900", "ALUGUEL", { kind: "expense" }));
    const pay = ["2026-01-05", "2026-02-05", "2026-03-05"].map((d) => tx("cc", d, "5000", "SALARIO", { kind: "income" }));
    const recs = detectRecurrences([...rent, ...pay]);
    const items = expandRecurrences(recs, "2026-04-12", "2026-05-31");
    const rentItems = items.filter((i) => i.label === "ALUGUEL");
    expect(rentItems.map((i) => i.date)).toEqual(["2026-04-12", "2026-05-10"]);
    expect(items.filter((i) => i.label === "SALARIO").every((i) => !i.certain)).toBe(true);
    const salaryKey = recs.find((r) => r.kind === "income")!.key;
    expect(expandRecurrences(recs, "2026-04-12", "2026-05-31", new Set([salaryKey])).filter((i) => i.label === "SALARIO").every((i) => i.certain)).toBe(true);
  });

  it("rendimento dentro do investimento não vira caixa", () => {
    const y = ["2026-01-28", "2026-02-28", "2026-03-28"].map((d) => tx("inv", d, "120", "RENDIMENTO", { kind: "income" }));
    expect(cashRecurrences(detectRecurrences(y), accounts)).toHaveLength(0);
  });
});

describe("entrada da projeção", () => {
  const base = {
    today: "2026-03-01",
    accounts,
    bills: [{ id: "b", accountId: "card", closingDate: "2026-02-25", dueDate: "2026-03-05", total: c("800") }],
    cards: [{ accountId: "card", nextDueDate: "2026-04-05" }],
    futureInstallments: [{ id: "i", date: "2026-04-05", amount: -c("100"), label: "TV 3/10", certain: true }],
    scheduled: [],
    reserve: c("500"),
    horizonDays: 30,
  };

  it("divide a dívida do cartão em fatura fechada e ciclo aberto, sem descontar do saldo da conta", () => {
    const b = buildProjectionInput({
      ...base,
      txs: [],
      balances: [
        { accountId: "cc", balance: c("3000") },
        { accountId: "card", balance: c("-1000") },
        { accountId: "inv", balance: c("9000") },
      ],
      recurringTxIds: new Set(),
    });
    expect(b.input.liquidBalance).toBe(c("3000"));
    expect(b.cardObligations[0]).toMatchObject({ billed: c("800"), unbilled: c("200") });
    const card = b.input.scheduled.filter((s) => s.id.startsWith("bill:") || s.id.startsWith("cycle:"));
    expect(card.reduce((s, x) => s - x.amount, 0n)).toBe(c("1000")); // a dívida aparece uma vez só
  });

  it("gasto variável exclui recorrência e parcela e desconta estorno", () => {
    const sub = tx("card", "2026-02-10", "-50", "SPOTIFY", { kind: "expense" });
    const inst = tx("card", "2026-02-10", "-100", "TV 2/10", { kind: "expense", installmentNumber: 2, installmentTotal: 10 });
    const buy = tx("card", "2026-02-10", "-80", "MERCADO", { kind: "expense" });
    const ref = tx("card", "2026-02-10", "30", "ESTORNO MERCADO", { kind: "refund" });
    const first = tx("cc", "2026-02-01", "-10", "PADARIA", { kind: "expense" });
    const b = buildProjectionInput({
      ...base,
      txs: [first, sub, inst, buy, ref],
      balances: [{ accountId: "cc", balance: c("3000") }],
      recurringTxIds: new Set([sub.id]),
    });
    expect(b.historyStart).toBe("2026-02-01"); // começa no primeiro dado, não em dias vazios
    expect(b.input.variableHistory).toHaveLength(28);
    expect(b.input.variableHistory[0]).toBe(c("10"));
    expect(b.input.variableHistory[9]).toBe(c("50")); // 80 − 30; sem Spotify, sem parcela
  });
});

describe("pipeline da demo", () => {
  const d = buildDashboard(buildDemoData());

  it("despesa do mês nunca inclui fatura, transferência ou aplicação", () => {
    for (const m of d.months) {
      const inMonth = d.txs.filter((t) => t.date.startsWith(m.month) && !t.removedAt);
      const excluded = inMonth.filter((t) => ["card_payment", "transfer_internal", "investment_move"].includes(t.kind));
      const naive = monthTotals(inMonth.map((t) => ({ ...t, kind: t.amount < 0n ? "expense" : "income" })), m.month);
      if (excluded.length) expect(naive.spent).toBeGreaterThan(m.spent);
    }
    expect(d.txs.filter((t) => t.description === "PAGAMENTO FATURA CARTAO").every((t) => t.kind === "card_payment")).toBe(true);
  });

  it("patrimônio da curva bate com o patrimônio das contas", () => {
    expect(d.worthSeries.at(-1)!.net).toBe(d.worth.net);
  });

  it("deixa uma única pendência para o PIX ambíguo e não confirma rendimento como caixa", () => {
    expect(d.ambiguities).toHaveLength(1);
    expect(d.ambiguities[0]!.txIds).toHaveLength(3);
    expect(d.recurrences.some((r) => /RENDIMENTO/.test(r.label))).toBe(false);
  });

  it("Livre é coerente com a projeção e a reserva", () => {
    expect(d.livre.free).toBe(d.livre.lowest.balance - d.data.reserve);
    expect(d.livre.variableMethod).toBe("rolling");
    const cons = d.scenarios.conservative.days.at(-1)!.balance;
    const opt = d.scenarios.optimistic.days.at(-1)!.balance;
    expect(cons <= opt).toBe(true);
  });
});

describe("recorrência que parou", () => {
  it("sai da projeção depois da tolerância", async () => {
    const { activeRecurrences } = await import("../src/engines/recurrence.js");
    const r = (nextDate: string, period: "monthly" | "weekly") => ({ key: nextDate + period, nextDate, period }) as never;
    const out = activeRecurrences([r("2026-06-09", "monthly"), r("2026-11-25", "monthly"), r("2026-11-23", "monthly"), r("2026-12-01", "weekly"), r("2026-11-30", "weekly")], "2026-12-04");
    expect(out.map((x: { key: string }) => x.key)).toEqual(["2026-11-25monthly", "2026-12-01weekly"]);
  });
});
