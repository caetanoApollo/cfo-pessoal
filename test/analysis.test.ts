import { describe, expect, it } from "vitest";
import {
  categoriesForMonth,
  monthCash,
  monthPartPattern,
  monthRange,
  monthToDate,
  monthlyTotals,
  previousMonth,
  spendEntries,
  weekdayPattern,
  whoRanking,
} from "../src/engines/analysis.js";
import type { Tx, TxKind } from "../src/domain/types.js";

let n = 0;
const tx = (date: string, amount: bigint, kind: TxKind, categoryId: string, description = "LOJA", extra: Partial<Tx> = {}): Tx => ({
  id: `t${++n}`,
  accountId: "a",
  externalId: `e${n}`,
  date,
  amount,
  description,
  kind,
  categoryId,
  ...extra,
});
const who = (t: Tx) => t.description;

describe("lançamentos de gasto", () => {
  it("conta despesa, abate estorno na categoria da compra e ignora o resto", () => {
    const compra = tx("2026-11-03", -10_000n, "expense", "compras", "LOJA A");
    const txs = [
      compra,
      tx("2026-11-05", 4_000n, "refund", "outros", "ESTORNO", { refundOfId: compra.id }),
      tx("2026-11-06", -50_000n, "card_payment", "contas"),
      tx("2026-11-07", -20_000n, "transfer_internal", "pix_pessoas"),
      tx("2026-11-08", 300_000n, "income", "outros"),
      tx("2026-11-09", -999n, "expense", "mercado", "X", { removedAt: "2026-11-10" }),
    ];
    const e = spendEntries(txs, who);
    expect(e).toHaveLength(2);
    expect(e[1]).toMatchObject({ value: -4_000n, category: "compras", who: "LOJA A" });
    expect(monthlyTotals(e, ["2026-11"])[0]!.total).toBe(6_000n);
  });
});

describe("meses", () => {
  it("vira o ano nos dois sentidos", () => {
    expect(previousMonth("2026-01")).toBe("2025-12");
    expect(monthRange("2025-11", "2026-02")).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
  });
});

describe("categorias do mês", () => {
  const txs = [
    tx("2026-11-02", -30_000n, "expense", "mercado"),
    tx("2026-11-10", -10_000n, "expense", "restaurantes"),
    tx("2026-10-02", -15_000n, "expense", "mercado"),
    tx("2026-09-02", -15_000n, "expense", "mercado"),
    tx("2026-08-02", -6_000n, "expense", "lazer"),
  ];
  const rows = categoriesForMonth(spendEntries(txs, who), "2026-11", 3);

  it("ordena pelo total e calcula a parte de cada uma", () => {
    expect(rows.map((r) => r.category)).toEqual(["mercado", "restaurantes", "lazer"]);
    expect(rows[0]!.share).toBe(75);
  });

  it("compara com a média dos três meses, contando mês sem gasto como zero", () => {
    expect(rows[0]!.baseline).toBe(10_000n);
    expect(rows[0]!.delta).toBe(20_000n);
    expect(rows[2]).toMatchObject({ total: 0n, baseline: 2_000n, delta: -2_000n });
  });
});

describe("onde e com quem", () => {
  it("agrupa por destinatário com total, vezes, média e última data", () => {
    const txs = [
      tx("2026-11-01", -2_000n, "expense", "restaurantes", "CAFE"),
      tx("2026-11-15", -4_000n, "expense", "restaurantes", "CAFE"),
      tx("2026-11-20", -5_000n, "expense", "compras", "LOJA"),
      tx("2026-10-20", -99_000n, "expense", "compras", "FORA"),
    ];
    const r = whoRanking(spendEntries(txs, who), "2026-11-01", "2026-11-30");
    expect(r.map((x) => x.who)).toEqual(["CAFE", "LOJA"]);
    expect(r[0]).toMatchObject({ total: 6_000n, count: 2, average: 3_000n, last: "2026-11-15" });
  });
});

describe("padrões", () => {
  it("média por dia da semana divide pelas ocorrências do dia, não pelos dias com gasto", () => {
    // 2026-11-01 é domingo; de 01 a 14 há dois domingos.
    const txs = [tx("2026-11-01", -6_000n, "expense", "lazer")];
    const w = weekdayPattern(spendEntries(txs, who), "2026-11-01", "2026-11-14");
    expect(w[0]).toBe(3_000n);
    expect(w[1]).toBe(0n);
  });

  it("partes do mês somam por faixa e dividem pelo número de meses", () => {
    const txs = [tx("2026-10-03", -4_000n, "expense", "mercado"), tx("2026-11-07", -2_000n, "expense", "mercado"), tx("2026-11-30", -8_000n, "expense", "mercado")];
    expect(monthPartPattern(spendEntries(txs, who), ["2026-10", "2026-11"])).toEqual([3_000n, 0n, 0n, 4_000n]);
  });
});

describe("mês até agora", () => {
  it("compara com o mesmo dia do mês anterior e limita ao último dia dele", () => {
    const txs = [
      tx("2026-02-10", -1_000n, "expense", "mercado"),
      tx("2026-02-28", -2_000n, "expense", "mercado"),
      tx("2026-03-05", -500n, "expense", "mercado"),
      tx("2026-03-30", -700n, "expense", "mercado"),
    ];
    const m = monthToDate(spendEntries(txs, who), "2026-03-30");
    expect(m.current).toBe(1_200n);
    expect(m.previousSamePoint).toBe(3_000n);
    expect(m.previousFull).toBe(3_000n);
    expect(m.daysInMonth).toBe(31);
    expect(m.currentCurve).toHaveLength(30);
    expect(m.previousCurve).toHaveLength(28);
  });
});

describe("monthCash", () => {
  it("parte do saldo que sobrou do mês anterior e ignora o cartão", () => {
    const cash = new Set(["a"]);
    const txs = [
      tx("2026-11-05", 100000n, "income", "outros"),
      tx("2026-11-20", -30000n, "expense", "mercado"),
      tx("2026-12-02", -5000n, "expense", "mercado"),
      { ...tx("2026-12-03", -9999n, "expense", "mercado"), accountId: "card" },
    ];
    const dez = monthCash(cash, { a: 20000n }, "2026-11-01", txs, "2026-12", "2026-12-05");
    expect(dez).toMatchObject({ start: 90000n, end: 85000n });
    expect(dez.flows.spent).toBe(-5000n);
    const nov = monthCash(cash, { a: 20000n }, "2026-11-01", txs, "2026-11", "2026-12-05");
    expect(nov).toMatchObject({ start: 20000n, end: 90000n, flows: { income: 100000n, spent: -30000n } });
    expect(monthCash(cash, { a: 20000n }, "2026-11-01", txs, "2026-10", "2026-12-05").start).toBeNull();
  });
});
