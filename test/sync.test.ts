import { describe, expect, it } from "vitest";
import { mergeSync } from "../src/ingest/sync.js";
import { normalizeTransaction, normalizeAccount } from "../src/ingest/pluggy.js";
import { tx } from "./helpers.js";

const newId = (() => {
  let i = 0;
  return () => `id${++i}`;
})();

describe("sincronização idempotente", () => {
  const win = [{ accountId: "cc", from: "2026-03-01", to: "2026-03-31" }];

  it("rodar duas vezes com a mesma entrada não duplica nem altera", () => {
    const incoming = [tx("cc", "2026-03-05", "-10", "A", { id: "" }), tx("cc", "2026-03-06", "-20", "B", { id: "" })];
    const first = mergeSync([], incoming, win, "2026-04-01T00:00:00Z", newId);
    const second = mergeSync(first.txs, incoming, win, "2026-04-02T00:00:00Z", newId);
    expect(first.inserted).toBe(2);
    expect(second.inserted).toBe(0);
    expect(second.updated).toBe(0);
    expect(second.txs).toEqual(first.txs);
  });

  it("marca como removida em vez de apagar, e restaura se voltar", () => {
    const a = tx("cc", "2026-03-05", "-10", "A", { id: "" });
    const b = tx("cc", "2026-03-06", "-20", "B", { id: "" });
    const s1 = mergeSync([], [a, b], win, "2026-04-01T00:00:00Z", newId);
    const s2 = mergeSync(s1.txs, [a], win, "2026-04-02T00:00:00Z", newId);
    expect(s2.markedRemoved).toBe(1);
    expect(s2.txs).toHaveLength(2);
    expect(s2.txs.find((t) => t.externalId === b.externalId)!.removedAt).toBe("2026-04-02T00:00:00Z");
    const s3 = mergeSync(s2.txs, [a, b], win, "2026-04-03T00:00:00Z", newId);
    expect(s3.restored).toBe(1);
    expect(s3.txs.find((t) => t.externalId === b.externalId)!.removedAt).toBeNull();
  });

  it("não marca como removida transação fora da janela lida", () => {
    const old = tx("cc", "2025-01-10", "-5", "Antiga", { id: "x1" });
    const r = mergeSync([old], [], win, "2026-04-01T00:00:00Z", newId);
    expect(r.markedRemoved).toBe(0);
    expect(r.txs[0]!.removedAt ?? null).toBeNull();
  });

  it("preserva categoria e kind fixado pelo usuário quando a origem muda a descrição", () => {
    const mine = tx("cc", "2026-03-05", "-10", "PAG*LOJA", { id: "x1", categoryId: "mercado", kind: "expense", kindLocked: true });
    const inc = { ...mine, description: "PAG*LOJA SAO PAULO", categoryId: null, kind: "unclassified" as const, kindLocked: false };
    const r = mergeSync([mine], [inc], win, "2026-04-01T00:00:00Z", newId);
    expect(r.updated).toBe(1);
    const out = r.txs[0]!;
    expect(out.description).toBe("PAG*LOJA SAO PAULO");
    expect(out.categoryId).toBe("mercado");
    expect(out.kindLocked).toBe(true);
  });
});

describe("normalização da Pluggy", () => {
  it("usa type e módulo do valor, então cartão com valor positivo ou negativo dá o mesmo sinal", () => {
    const base = { id: "p1", accountId: "a1", description: "Compra", date: "2026-03-05T00:00:00.000Z", status: "POSTED" as const };
    expect(normalizeTransaction({ ...base, amount: 59.9, type: "DEBIT" }).amount).toBe(-5990n);
    expect(normalizeTransaction({ ...base, amount: -59.9, type: "DEBIT" }).amount).toBe(-5990n);
    expect(normalizeTransaction({ ...base, amount: 100, type: "CREDIT" }).amount).toBe(10000n);
    expect(normalizeTransaction({ ...base, amount: 59.9, type: "DEBIT" }).date).toBe("2026-03-05");
  });
  it("mapeia tipos de conta", () => {
    expect(normalizeAccount({ id: "1", type: "CREDIT", subtype: "CREDIT_CARD", name: "Cartão", balance: 0 }).type).toBe("credit_card");
    expect(normalizeAccount({ id: "2", type: "BANK", subtype: "SAVINGS_ACCOUNT", name: "Poup", balance: 0 }).type).toBe("savings");
    expect(normalizeAccount({ id: "3", type: "BANK", subtype: "CHECKING_ACCOUNT", name: "CC", balance: 0 }).type).toBe("checking");
  });
});
