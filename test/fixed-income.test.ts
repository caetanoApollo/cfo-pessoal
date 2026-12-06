import { describe, expect, it } from "vitest";
import { easter, expandFixedIncomes, isBusinessDay, lastBusinessDay, type FixedIncome } from "../src/engines/fixedIncome.js";
import type { Tx } from "../src/domain/types.js";

const empresa: FixedIncome = { key: "empresa-exemplo", label: "Salário (empresa exemplo)", amount: 500000n, rule: "last_business_day", match: "empresa exemplo" };
const credit = (date: string): Tx => ({
  id: date, accountId: "nu", externalId: date, date, amount: 500000n, description: "Transferência Recebida|EMPRESA EXEMPLO COMERCIO INTERNACIONAL LTDA",
  kind: "income", transferGroupId: null, billId: null, refundOfId: null, merchantId: null, categoryId: null, removedAt: null,
});

describe("calendário bancário", () => {
  it("calcula a Páscoa", () => {
    expect(easter(2026)).toBe("2026-04-05");
    expect(easter(2027)).toBe("2027-03-28");
    expect(easter(2018)).toBe("2018-04-01");
  });
  it("último dia útil pula fim de semana, 31/12 e feriados móveis", () => {
    expect(lastBusinessDay(2026, 10)).toBe("2026-10-30"); // 31/10 é sábado
    expect(lastBusinessDay(2026, 11)).toBe("2026-11-30"); // segunda
    expect(lastBusinessDay(2026, 12)).toBe("2026-12-30"); // 31/12 sem expediente bancário
    expect(lastBusinessDay(2027, 1)).toBe("2027-01-29"); // 30 e 31 caem no fim de semana
    expect(lastBusinessDay(2018, 3)).toBe("2018-03-29"); // 30/03/2018 foi Sexta-feira Santa
    expect(lastBusinessDay(2018, 5)).toBe("2018-05-30"); // 31/05/2018 foi Corpus Christi
    expect(isBusinessDay("2026-11-20")).toBe(false);
  });
});

describe("receita fixa na projeção", () => {
  it("bate com os dois pagamentos reais da empresa (30/10 e 30/11)", () => {
    expect(lastBusinessDay(2026, 10)).toBe(credit("2026-10-30").date);
    expect(lastBusinessDay(2026, 11)).toBe(credit("2026-11-30").date);
  });
  it("agenda os próximos meses como receita certa", () => {
    const s = expandFixedIncomes([empresa], [credit("2026-11-30")], "2026-12-04", "2027-03-03");
    expect(s.map((x) => x.date)).toEqual(["2026-12-30", "2027-01-29", "2027-02-26"]);
    expect(s.every((x) => x.certain && x.amount === 500000n)).toBe(true);
  });
  it("não agenda o mês que já caiu, mesmo adiantado alguns dias", () => {
    const s = expandFixedIncomes([empresa], [credit("2026-12-28")], "2026-12-28", "2027-01-10");
    expect(s).toHaveLength(0);
  });
});

describe("receita avulsa", () => {
  const dez = { key: "d", date: "2026-12-17", amount: 1000000n, label: "Receita avulsa (empresa exemplo)", match: "empresa exemplo", replacesFixed: true };
  it("décimo: 16 mil no dia 17 no lugar dos 8 mil do dia 30, e janeiro volta ao normal", () => {
    const s = expandFixedIncomes([empresa], [], "2026-12-04", "2027-02-01", [dez]);
    expect(s.map((x) => [x.date, x.amount])).toEqual([["2026-12-17", 1000000n], ["2027-01-29", 500000n]]);
  });
  it("com --soma entra além do salário", () => {
    const s = expandFixedIncomes([empresa], [], "2026-12-04", "2027-01-01", [{ ...dez, replacesFixed: false }]);
    expect(s.map((x) => x.date)).toEqual(["2026-12-17", "2026-12-30"]);
  });
  it("sai da projeção quando o crédito cai", () => {
    const s = expandFixedIncomes([empresa], [{ ...credit("2026-12-16"), amount: 1000000n }], "2026-12-16", "2027-01-01", [dez]);
    expect(s).toHaveLength(0);
  });
});
