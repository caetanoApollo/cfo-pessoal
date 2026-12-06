import { describe, expect, it } from "vitest";
import { reconcile } from "../src/ledger/reconcile.js";
import { ledgerBalance, monthTotals, netWorth } from "../src/ledger/metrics.js";
import { parseCents } from "../src/domain/money.js";
import type { Account, CardBill, Tx } from "../src/domain/types.js";
import { accounts, tx } from "./helpers.js";

function marchLedger() {
  return [
    tx("cc", "2026-03-05", "5000", "Salário empresa X"),
    tx("card", "2026-03-06", "-300", "Mercado Bom Preço"),
    tx("card", "2026-03-10", "-200", "Restaurante Sabor"),
    tx("card", "2026-03-12", "-150", "Loja Tênis Veloz"),
    tx("card", "2026-03-20", "150", "Estorno Loja Tênis Veloz"),
    tx("cc", "2026-03-25", "-500", "Pagamento fatura cartão"),
    tx("card", "2026-03-25", "500", "Pagamento recebido"),
    tx("cc", "2026-03-26", "-1000", "TED enviada"),
    tx("sv", "2026-03-26", "1000", "TED recebida"),
    tx("cc", "2026-03-28", "-500", "Aplicação RDB"),
    tx("inv", "2026-03-28", "500", "Aplicação"),
  ];
}

describe("teste de aceite do blueprint", () => {
  it("o total de despesas não conta fatura nem transferência, e o patrimônio bate com a soma manual", () => {
    const bills: CardBill[] = [
      { id: "b1", accountId: "card", closingDate: "2026-03-20", dueDate: "2026-03-25", total: parseCents("500") },
    ];
    const r = reconcile(accounts, marchLedger(), bills);
    const m = monthTotals(r.txs, "2026-03");

    expect(m.spent).toBe(parseCents("500")); // 300 + 200 + (150 - 150 de estorno)
    expect(m.income).toBe(parseCents("5000"));
    expect(m.net).toBe(parseCents("4500"));
    expect(m.savingsRate).toBe(0.9);

    // Sem a reconciliação, a fatura e a transferência contariam em dobro.
    const naive = marchLedger().filter((t) => t.amount < 0n).reduce((s, t) => s - t.amount, 0n);
    expect(naive).toBeGreaterThan(m.spent);

    // Patrimônio líquido pelo ledger bate com receita menos despesa líquida, pois tudo começou em zero.
    const balances = accounts.map((a) => ({ accountId: a.id, balance: ledgerBalance(r.txs, a.id) }));
    const nw = netWorth(accounts, balances);
    expect(nw.net).toBe(m.net);
    expect(nw.liquid).toBe(parseCents("4000"));
    expect(nw.liabilities).toBe(0n);
  });

  it("liga a fatura ao débito que a pagou", () => {
    const bills: CardBill[] = [
      { id: "b1", accountId: "card", closingDate: "2026-03-20", dueDate: "2026-03-25", total: parseCents("500") },
    ];
    const r = reconcile(accounts, marchLedger(), bills);
    const debit = r.txs.find((t) => t.description === "Pagamento fatura cartão")!;
    expect(debit.kind).toBe("card_payment");
    expect(debit.billId).toBe("b1");
    expect(r.bills[0]!.paymentTransactionId).toBe(debit.id);
    expect(r.bills[0]!.paidAt).toBe("2026-03-25");
    const credit = r.txs.find((t) => t.description === "Pagamento recebido")!;
    expect(credit.kind).toBe("card_payment");
    expect(credit.transferGroupId).toBe(debit.transferGroupId);
  });
});

describe("classificação", () => {
  it("fatura sem cadastro é reconhecida por descrição e por par", () => {
    const r = reconcile(accounts, marchLedger());
    const kinds = Object.fromEntries(r.txs.map((t) => [t.description, t.kind]));
    expect(kinds["Pagamento fatura cartão"]).toBe("card_payment");
    expect(kinds["Pagamento recebido"]).toBe("card_payment");
    expect(kinds["TED enviada"]).toBe("transfer_internal");
    expect(kinds["TED recebida"]).toBe("transfer_internal");
    expect(kinds["Aplicação RDB"]).toBe("investment_move");
    expect(kinds["Aplicação"]).toBe("investment_move");
    expect(kinds["Salário empresa X"]).toBe("income");
    expect(kinds["Mercado Bom Preço"]).toBe("expense");
  });

  it("estorno é ligado à compra original", () => {
    const r = reconcile(accounts, marchLedger());
    const refund = r.txs.find((t) => t.description.startsWith("Estorno"))!;
    const original = r.txs.find((t) => t.description === "Loja Tênis Veloz")!;
    expect(refund.kind).toBe("refund");
    expect(refund.refundOfId).toBe(original.id);
    expect(r.stats.refund_linked).toBe(1);
  });

  it("estorno parcial abate só o valor devolvido", () => {
    const t = [tx("card", "2026-03-01", "-200", "Livraria Central"), tx("card", "2026-03-04", "50", "Estorno Livraria Central")];
    const r = reconcile(accounts, t);
    expect(r.txs[1]!.refundOfId).toBe(r.txs[0]!.id);
    expect(monthTotals(r.txs, "2026-03").spent).toBe(parseCents("150"));
  });

  it("rendimento em conta de investimento é receita e aplicação não é", () => {
    const t = [tx("inv", "2026-03-31", "12.34", "Rendimento CDB"), tx("inv", "2026-03-10", "-300", "Resgate")];
    const r = reconcile(accounts, t);
    expect(r.txs[0]!.kind).toBe("income");
    expect(r.txs[1]!.kind).toBe("investment_move");
  });

  it("duas transferências idênticas e simultâneas ficam ambíguas em vez de casar errado", () => {
    const t = [
      tx("cc", "2026-03-10", "-100", "Pix a"),
      tx("cc", "2026-03-10", "-100", "Pix b"),
      tx("sv", "2026-03-10", "100", "Pix recebido"),
    ];
    const r = reconcile(accounts, t);
    expect(r.ambiguities).toHaveLength(1);
    expect(r.ambiguities[0]!.txIds.sort()).toEqual(t.map((x) => x.id).sort());
    expect(r.txs.every((x) => x.kind !== "transfer_internal")).toBe(true);
  });

  it("entre dois candidatos, casa com o mais próximo em data", () => {
    const t = [
      tx("cc", "2026-03-10", "-100", "Saída"),
      tx("sv", "2026-03-12", "100", "Entrada tarde"),
      tx("sv", "2026-03-11", "100", "Entrada cedo"),
    ];
    const r = reconcile(accounts, t);
    expect(r.txs[0]!.kind).toBe("transfer_internal");
    expect(r.txs[2]!.kind).toBe("transfer_internal");
    expect(r.txs[1]!.kind).toBe("income"); // sobra, sem par
  });

  it("Pix para uma pessoa e Pix de outra no mesmo valor e dia não viram transferência", () => {
    const t = [
      tx("cc", "2026-03-14", "-88.50", "Transferência enviada pelo Pix|JOSE C. R. EXEMPLO LTD"),
      tx("sv", "2026-03-14", "88.50", "RECEBIMENTO PIX|52998224725 CARLOS DE SOUZA PEREIRA"),
      // O titular recebe de você em mais de um par: esses continuam valendo, mesmo com a empresa na outra ponta.
      tx("cc", "2026-03-20", "-4000", "Transferência enviada pelo Pix|FULANO DE TAL DA SILVA"),
      tx("sv", "2026-03-20", "4000", "RECEBIMENTO PIX|11444777000161 EMPRESA DOIS DESENVOLVIM"),
      tx("cc", "2026-03-25", "-1.75", "Transferência enviada pelo Pix|FULANO DE TAL DA SILVA"),
      tx("sv", "2026-03-25", "1.75", "RECEBIMENTO PIX|11444777000161 EMPRESA DOIS DESENVOLVIM"),
    ];
    const r = reconcile(accounts, t);
    expect(r.txs.map((x) => x.kind)).toEqual(["expense", "income", "transfer_internal", "transfer_internal", "transfer_internal", "transfer_internal"]);
  });

  it("crédito da conta investimento na conta corrente (CI/CC) é investimento, não receita", () => {
    const r = reconcile(accounts, [tx("cc", "2026-03-02", "46.35", "CRED TRANSF CI/CC")]);
    expect(r.txs[0]!.kind).toBe("investment_move");
  });

  it("não casa pares fora da janela nem dentro da mesma conta", () => {
    const t = [
      tx("cc", "2026-03-10", "-100", "A"),
      tx("sv", "2026-03-20", "100", "B"),
      tx("cc", "2026-03-10", "100", "C"),
    ];
    const r = reconcile(accounts, t);
    expect(r.txs.map((x) => x.kind)).toEqual(["expense", "income", "income"]);
  });

  it("respeita kind fixado pelo usuário e ignora removidas na origem", () => {
    const t = [
      tx("cc", "2026-03-10", "-100", "Pix", { kind: "expense", kindLocked: true }),
      tx("sv", "2026-03-10", "100", "Pix recebido"),
      tx("cc", "2026-03-11", "-70", "Sumiu", { removedAt: "2026-03-12T00:00:00Z" }),
    ];
    const r = reconcile(accounts, t);
    expect(r.txs[0]!.kind).toBe("expense");
    expect(r.txs[1]!.kind).toBe("income");
    expect(r.txs[2]!.removedAt).not.toBeNull();
    expect(monthTotals(r.txs, "2026-03").spent).toBe(parseCents("100"));
  });

  it("é idempotente: reconciliar o resultado dá o mesmo resultado", () => {
    const once = reconcile(accounts, marchLedger());
    const twice = reconcile(accounts, once.txs, once.bills);
    expect(twice.txs).toEqual(once.txs);
  });

  it("usa a competência, não a data do lançamento, para agrupar por mês", () => {
    const t = [tx("card", "2026-04-02", "-80", "Compra", { competence: "2026-03-30" })];
    const r = reconcile(accounts, t);
    expect(monthTotals(r.txs, "2026-03").spent).toBe(parseCents("80"));
    expect(monthTotals(r.txs, "2026-04").spent).toBe(0n);
  });
});

describe("patrimônio", () => {
  it("dívida de cartão é obrigação e não reduz o saldo líquido em conta", () => {
    const nw = netWorth(
      accounts,
      [
        { accountId: "cc", balance: parseCents("3000") },
        { accountId: "card", balance: parseCents("-800") },
        { accountId: "inv", balance: parseCents("10000") },
      ],
      [{ name: "Carro", value: parseCents("30000") }],
      [{ name: "Financiamento", value: parseCents("12000") }],
    );
    expect(nw.liquid).toBe(parseCents("3000"));
    expect(nw.gross).toBe(parseCents("43000"));
    expect(nw.liabilities).toBe(parseCents("12800"));
    expect(nw.net).toBe(parseCents("30200"));
  });
});

describe("padrões de investimento da Sicredi", () => {
  it("reconhece aplicação e resgate abreviados e a transferência para a conta investimento", async () => {
    const { reconcile, DEFAULT_OPTIONS } = await import("../src/ledger/reconcile.js");
    const descs = ["APLIC. FINANC. FUNDOS", "RESG.APLIC.FIN.AVISO PREV", "DÉBITO TRANSF CC/CI", "DEB TRANSF CC/CI"];
    const acc = [{ id: "c", name: "Sicredi", type: "checking" as const }];
    const txs = descs.map((d, i) => ({ id: `t${i}`, accountId: "c", externalId: `t${i}`, date: "2026-10-01", amount: -1000n, description: d, kind: "unclassified" as const, transferGroupId: null, billId: null, refundOfId: null, merchantId: null, categoryId: null, removedAt: null }));
    const extra = { id: "x", accountId: "c", externalId: "x", date: "2026-10-01", amount: -1000n, description: "COMPRA APLICATIVO", kind: "unclassified" as const, transferGroupId: null, billId: null, refundOfId: null, merchantId: null, categoryId: null, removedAt: null };
    const r = reconcile(acc, [...txs, extra], [], DEFAULT_OPTIONS);
    expect(r.txs.filter((t) => t.id !== "x").every((t) => t.kind === "investment_move")).toBe(true);
    expect(r.txs.find((t) => t.id === "x")!.kind).toBe("expense");
  });
});

describe("transferência para si mesmo sem revisão manual", () => {
  const accs: Account[] = [
    { id: "cc", type: "checking", name: "Conta" } as Account,
    { id: "sv", type: "checking", name: "Outro banco" } as Account,
  ];
  const t = (id: string, account: string, date: string, v: string, d: string, extra: Partial<Tx> = {}): Tx =>
    ({ id, accountId: account, date, amount: parseCents(v), description: d, kind: "unclassified", ...extra }) as Tx;

  it("dois Pix iguais no mesmo dia: casa o que foi para você, o outro fica gasto", () => {
    const r = reconcile(accs, [
      t("a", "cc", "2026-03-10", "-100", "Transferência enviada pelo Pix|FULANO DE TAL DA SILVA"),
      t("b", "cc", "2026-03-10", "-100", "Transferência enviada pelo Pix|MERCADO EXEMPLO"),
      t("c", "sv", "2026-03-10", "100", "RECEBIMENTO PIX|FULANO DE TAL DA SILVA"),
    ]);
    expect(r.ambiguities).toEqual([]);
    expect(r.txs.find((x) => x.id === "a")!.kind).toBe("transfer_internal");
    expect(r.txs.find((x) => x.id === "b")!.kind).toBe("expense");
  });

  it("aprende com transferência que você já marcou", () => {
    const r = reconcile(accs, [
      t("old", "cc", "2026-02-01", "-50", "Transferência enviada pelo Pix|FULANO S", { kind: "transfer_internal", kindLocked: true }),
      t("a", "cc", "2026-03-10", "-100", "Transferência enviada pelo Pix|FULANO S"),
      t("b", "cc", "2026-03-10", "-100", "Pix sem nome"),
      t("c", "sv", "2026-03-10", "100", "RECEBIMENTO PIX|EMPRESA QUE PAGA"),
    ]);
    expect(r.ambiguities).toEqual([]);
    expect(r.txs.find((x) => x.id === "a")!.kind).toBe("transfer_internal");
  });
});
