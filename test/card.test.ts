import { describe, expect, it } from "vitest";
import { analyzeCard } from "../src/engines/card.js";
import type { CardBill, Tx } from "../src/domain/types.js";

// Formato visto no MeuPluggy em 2026-12: fatura fechada em 19/11 já paga, nenhuma compra lida
// depois do fechamento e o banco informando R$ 1.109,01 de limite usado.
const bills: CardBill[] = [{ id: "b-nov", accountId: "card", closingDate: "2026-11-19", dueDate: "2026-12-05", total: 122258n, paidAt: "2026-11-30" }];
const tx = (over: Partial<Tx>): Tx => ({
  id: over.id ?? "t", accountId: "card", externalId: over.id ?? "t", date: "2026-11-25", amount: -1000n, description: "LOJA",
  kind: "expense", transferGroupId: null, billId: null, refundOfId: null, merchantId: null, categoryId: null, removedAt: null, ...over,
});

describe("ciclo aberto do cartão", () => {
  it("usa a dívida do banco quando as transações não a explicam e avisa", () => {
    const a = analyzeCard("card", [tx({ id: "c1", amount: -5000n })], bills, "2026-12-04", "2026-12-05", 110901n);
    expect(a.cycle.unbilled).toBe(110901n);
    expect(a.cycle.nextDueDate).toBe("2027-01-05");
    expect(a.warnings.some((w) => w.includes("R$ 1.109,01") && w.includes("2027-01-05"))).toBe(true);
  });

  it("desconta parcelas futuras e fatura fechada em aberto da dívida, para não contar duas vezes", () => {
    const open: CardBill[] = [...bills.map((b) => ({ ...b, paidAt: null })), { id: "b-out", accountId: "card", closingDate: "2026-10-19", dueDate: "2026-11-05", total: 1n, paidAt: "2026-11-05" }];
    const parcel = tx({ id: "p", date: "2026-11-25", amount: -10000n, installmentNumber: 1, installmentTotal: 3, description: "TV 1/3" });
    const a = analyzeCard("card", [parcel], open, "2026-12-04", null, 122258n + 10000n + 20000n + 3000n);
    // dívida = fatura em aberto + compra no ciclo (100) + 2 parcelas futuras (200) + 30 sem explicação
    expect(a.futureInstallments).toHaveLength(2);
    expect(a.cycle.unbilled).toBe(13000n);
  });

  it("mantém o cálculo pelas transações quando ele explica a dívida", () => {
    const a = analyzeCard("card", [tx({ id: "c1", amount: -110901n })], bills, "2026-12-04", null, 110901n);
    expect(a.cycle.unbilled).toBe(110901n);
    expect(a.warnings.filter((w) => w.includes("dívida"))).toHaveLength(0);
  });
});
