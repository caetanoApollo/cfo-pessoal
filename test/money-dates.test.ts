import { describe, expect, it } from "vitest";
import { centsFromNumber, formatBRL, parseCents, splitEvenly, sum } from "../src/domain/money.js";
import { addDays, addMonths, diffDays, eachDay } from "../src/domain/dates.js";
import { mean, percentile } from "../src/engines/stats.js";

describe("money", () => {
  it("parseia e formata sem float", () => {
    expect(parseCents("1234.56")).toBe(123456n);
    expect(parseCents("-0.5")).toBe(-50n);
    expect(parseCents("10")).toBe(1000n);
    expect(() => parseCents("1.234")).toThrow();
    expect(formatBRL(-123456n)).toBe("-R$ 1.234,56");
    expect(formatBRL(5n)).toBe("R$ 0,05");
  });
  it("converte number de JSON arredondando ao centavo", () => {
    expect(centsFromNumber(19.99)).toBe(1999n);
    expect(centsFromNumber(0.1 + 0.2)).toBe(30n);
    expect(centsFromNumber(-12.345)).toBe(-1235n); // Math.round arredonda .5 para cima em módulo positivo
  });
  it("splitEvenly não perde centavo", () => {
    for (const total of [100n, 101n, -101n, 3n, 0n]) {
      const parts = splitEvenly(total, 3);
      expect(sum(parts)).toBe(total);
    }
  });
});

describe("dates", () => {
  it("soma dias e meses com fim de mês", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-11-15", 3)).toBe("2027-02-15");
    expect(diffDays("2026-03-01", "2026-03-31")).toBe(30);
    expect(eachDay("2026-02-27", "2026-03-02")).toHaveLength(4);
  });
  it("rejeita datas inexistentes", () => {
    expect(() => addDays("2026-02-30", 1)).toThrow();
  });
});

describe("estatística", () => {
  it("percentil interpola como percentile_cont", () => {
    const v = [10n, 20n, 30n, 40n, 50n];
    expect(percentile(v, 0)).toBe(10n);
    expect(percentile(v, 0.5)).toBe(30n);
    expect(percentile(v, 1)).toBe(50n);
    expect(percentile(v, 0.9)).toBe(46n);
    expect(mean(v)).toBe(30n);
  });
});
