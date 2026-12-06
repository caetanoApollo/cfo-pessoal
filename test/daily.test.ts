import { describe, expect, it } from "vitest";
import { dailyAllowance, variableSpentOn } from "../src/engines/daily.js";
import type { ProjectionInput, ScheduledItem } from "../src/engines/projection.js";

const base = (over: Partial<ProjectionInput> = {}): ProjectionInput => ({
  today: "2026-12-05",
  liquidBalance: 100_000n,
  reserve: 10_000n,
  scheduled: [],
  variableHistory: Array.from({ length: 40 }, (_, i) => BigInt(i < 33 ? 1_000 : 3_000)),
  horizonDays: 90,
  ...over,
});
const item = (date: string, amount: bigint, certain = true): ScheduledItem => ({ id: `${date}:${amount}`, date, amount, label: "x", certain });

describe("gasto por dia", () => {
  it("sem nada agendado, divide o que passa da reserva pelo horizonte", () => {
    const d = dailyAllowance({ input: base(), historyStart: "2026-10-26", spentToday: 0n, horizonDays: 30 });
    expect(d.perDay).toBe(3_000n);
    expect(d.bindingDays).toBe(30);
  });

  it("até o salário, o saldo de hoje é que limita", () => {
    const input = base({ scheduled: [item("2026-12-14", 800_000n)] });
    const d = dailyAllowance({ input, historyStart: "2026-10-26", spentToday: 0n, horizonDays: 30 });
    // 90.000 acima da reserva para 9 dias (5 a 13), o salário entra no dia 14.
    expect(d.perDay).toBe(10_000n);
    expect(d.bindingDate).toBe("2026-12-13");
  });

  it("uma fatura depois do salário pode apertar mais que o saldo de hoje", () => {
    const input = base({ liquidBalance: 400_000n, scheduled: [item("2026-12-10", -390_000n), item("2026-12-20", 300_000n)] });
    const d = dailyAllowance({ input, historyStart: "2026-10-26", spentToday: 0n, horizonDays: 30 });
    expect(d.bindingDate).toBe("2026-12-10");
    expect(d.perDay).toBe(0n);
  });

  it("receita incerta não entra", () => {
    const input = base({ scheduled: [item("2026-12-06", 1_000_000n, false)] });
    const d = dailyAllowance({ input, historyStart: "2026-10-26", spentToday: 0n, horizonDays: 30 });
    expect(d.perDay).toBe(3_000n);
  });

  it("o que já saiu hoje volta para o dia inteiro e sai do restante", () => {
    const d = dailyAllowance({ input: base({ liquidBalance: 99_000n }), historyStart: "2026-10-26", spentToday: 1_000n, horizonDays: 30 });
    expect(d.perDay).toBe(3_000n);
    expect(d.leftToday).toBe(2_000n);
  });

  it("reserva comprometida dá valor negativo, arredondado para baixo", () => {
    const d = dailyAllowance({ input: base({ liquidBalance: 9_999n }), historyStart: "2026-10-26", spentToday: 0n, horizonDays: 30 });
    expect(d.perDay).toBe(-1n);
  });

  it("média dos últimos 30 dias e os 7 dias mais recentes com data", () => {
    const d = dailyAllowance({ input: base(), historyStart: "2026-10-26", spentToday: 0n, horizonDays: 30 });
    // 23 dias de 1.000 e 7 de 3.000.
    expect(d.usualPerDay).toBe((23n * 1_000n + 7n * 3_000n) / 30n);
    expect(d.lastDays).toHaveLength(7);
    expect(d.lastDays.at(-1)).toEqual({ date: "2026-12-04", spent: 3_000n });
  });

  it("gasto do dia ignora recorrentes, parcelas e transferências", () => {
    const txs = [
      { id: "a", date: "2026-12-05", kind: "expense", amount: -500n },
      { id: "b", date: "2026-12-05", kind: "expense", amount: -700n },
      { id: "c", date: "2026-12-05", kind: "transfer_internal", amount: -9_000n },
      { id: "d", date: "2026-12-05", kind: "expense", amount: -2_000n, installmentTotal: 10 },
      { id: "e", date: "2026-12-05", kind: "refund", amount: 200n },
      { id: "f", date: "2026-12-04", kind: "expense", amount: -100n },
    ];
    expect(variableSpentOn(txs, "2026-12-05", new Set(["b"]))).toBe(300n);
  });
});
