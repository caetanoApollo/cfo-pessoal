import { describe, expect, it } from "vitest";
import { parseBRLInput } from "../web/format.js";

describe("entrada de valores em reais", () => {
  it("entende o formato brasileiro e o decimal com ponto", () => {
    expect(parseBRLInput("5.000")).toBe(500000n);
    expect(parseBRLInput("1.234.567")).toBe(123456700n);
    expect(parseBRLInput("1.234,56")).toBe(123456n);
    expect(parseBRLInput("R$ 89,9")).toBe(8990n);
    expect(parseBRLInput("12.5")).toBe(1250n);
    expect(parseBRLInput("abc")).toBeNull();
    expect(parseBRLInput("")).toBeNull();
  });
});

import { fromWire, toWire } from "../src/data/wire.js";

describe("transporte de centavos", () => {
  it("bigint vai e volta sem perder precisão", () => {
    const v = { a: 9007199254740993n, b: [1n, -2n], c: "x", d: { $c: 1, e: 2 } };
    expect(fromWire<typeof v>(toWire(v))).toEqual(v);
  });
});

describe("hora dos dados no topo", async () => {
  const { syncLabel } = await import("../web/format.js");
  it("converte o instante em UTC para o horário de Brasília", () => {
    expect(syncLabel("2026-12-06T14:09:00.000Z")).toBe("6 dez às 11:09");
    // Perto da meia-noite muda o dia.
    expect(syncLabel("2026-12-07T01:30:00Z")).toBe("6 dez às 22:30");
    expect(syncLabel("2026-12-06T14:09:00-03:00")).toBe("6 dez às 14:09");
  });
  it("hora já local fica como está", () => {
    expect(syncLabel("2026-12-06T11:09")).toBe("6 dez às 11:09");
  });
});
