/**
 * Pluggy falsa para testes, com respostas no formato dos tipos do pluggy-sdk 0.98.0.
 * Os dados são mutáveis para simular o que muda entre um dia e outro.
 */
import type { PluggyAccount, PluggyBill, PluggyInvestment, PluggyInvestmentTransaction, PluggyItem, PluggyTransaction } from "../src/ingest/pluggy.js";

export interface FakeState {
  items: Record<string, PluggyItem>;
  accounts: Record<string, PluggyAccount[]>;
  txs: Record<string, PluggyTransaction[]>;
  bills: Record<string, PluggyBill[]>;
  investments: Record<string, PluggyInvestment[]>;
  /** Movimentos de cada aplicação (GET /investments/{id}/transactions). */
  investmentTxs?: Record<string, PluggyInvestmentTransaction[]>;
  /** Respostas forçadas para um caminho, consumidas em ordem (ex.: [500, 500]). */
  failures: Record<string, number[]>;
  calls: string[];
  validKeys: Set<string>;
  pageSize?: number;
}

const day = (d: string, time = "T03:00:00.000Z") => `${d}${time}`;

function tx(id: string, accountId: string, date: string, amount: number, type: "DEBIT" | "CREDIT", description: string, extra: Partial<PluggyTransaction> = {}): PluggyTransaction {
  return { id, accountId, date: day(date), amount, type, description, status: "POSTED", category: null, creditCardMetadata: null, ...extra };
}

/** Dois bancos: Sicredi (corrente, cartão, investimentos) e Nubank (corrente). 60 dias de dados até 2026-03-31. */
export function initialState(): FakeState {
  const sic: PluggyItem = { id: "item-sic", connector: { id: 201, name: "Sicredi" }, status: "UPDATED", executionStatus: "SUCCESS", error: null, lastUpdatedAt: "2026-03-31T09:10:00.000Z" };
  const nu: PluggyItem = { id: "item-nu", connector: { id: 212, name: "Nubank" }, status: "UPDATED", executionStatus: "SUCCESS", error: null, lastUpdatedAt: "2026-03-31T08:00:00.000Z" };
  const cc: PluggyAccount = { id: "acc-cc", itemId: "item-sic", type: "BANK", subtype: "CHECKING_ACCOUNT", name: "Conta Corrente", balance: 5120.5 };
  const card: PluggyAccount = {
    id: "acc-card",
    itemId: "item-sic",
    type: "CREDIT",
    subtype: "CREDIT_CARD",
    name: "Cartão",
    marketingName: "Sicredi Mastercard Black",
    balance: 1480.0,
    creditData: { balanceCloseDate: "2026-03-28T03:00:00.000Z", balanceDueDate: "2026-04-05T03:00:00.000Z", creditLimit: 10000, availableCreditLimit: 8520 },
  };
  const nuAcc: PluggyAccount = { id: "acc-nu", itemId: "item-nu", type: "BANK", subtype: "CHECKING_ACCOUNT", name: "Conta", balance: 700 };

  const ccTxs: PluggyTransaction[] = [];
  const cardTxs: PluggyTransaction[] = [];
  const nuTxs: PluggyTransaction[] = [];
  // Gasto variável diário na conta para ter histórico suficiente.
  for (let i = 1; i <= 59; i++) {
    const d = new Date(Date.UTC(2026, 1, 1 + i - 1)).toISOString().slice(0, 10);
    if (i % 3 === 0) cardTxs.push(tx(`card-v${i}`, "acc-card", d, 40 + (i % 7) * 5, "DEBIT", "PADARIA BOM PAO"));
  }
  ccTxs.push(
    tx("cc-sal-1", "acc-cc", "2026-02-05", 6000, "CREDIT", "SALARIO"),
    tx("cc-sal-2", "acc-cc", "2026-03-05", 6000, "CREDIT", "SALARIO"),
    tx("cc-rent-1", "acc-cc", "2026-02-10", 1800, "DEBIT", "ALUGUEL"),
    tx("cc-rent-2", "acc-cc", "2026-03-10", 1800, "DEBIT", "ALUGUEL"),
    // Pagamento da fatura de fevereiro, com o crédito correspondente no cartão.
    tx("cc-bill-feb", "acc-cc", "2026-03-05", 900, "DEBIT", "PAGAMENTO FATURA CARTAO"),
    // PIX para a outra instituição.
    tx("cc-pix-nu", "acc-cc", "2026-03-12", 300, "DEBIT", "PIX ENVIADO"),
  );
  nuTxs.push(tx("nu-pix-in", "acc-nu", "2026-03-12", 300, "CREDIT", "PIX RECEBIDO"));
  cardTxs.push(
    tx("card-pay-feb", "acc-card", "2026-03-05", 900, "CREDIT", "PAGAMENTO RECEBIDO"),
    // Compra às 23h30 de Brasília do dia 20: 02:30Z do dia 21.
    tx("card-night", "acc-card", "2026-03-21", 120, "DEBIT", "RESTAURANTE NOITE", { date: "2026-03-21T02:30:00.000Z" }),
    tx("card-tv-2", "acc-card", "2026-03-15", 250, "DEBIT", "LOJA TV 02/04", { creditCardMetadata: { installmentNumber: 2, totalInstallments: 4, billId: "bill-mar" } }),
    tx("card-tv-1", "acc-card", "2026-02-15", 250, "DEBIT", "LOJA TV 01/04", { creditCardMetadata: { installmentNumber: 1, totalInstallments: 4, billId: "bill-feb" } }),
    tx("card-buy", "acc-card", "2026-03-29", 200, "DEBIT", "LIVRARIA CENTRAL"),
    tx("card-refund", "acc-card", "2026-03-30", 200, "CREDIT", "ESTORNO LIVRARIA CENTRAL"),
    tx("card-pending", "acc-card", "2026-03-31", 55, "DEBIT", "POSTO", { status: "PENDING" }),
  );
  const bills: PluggyBill[] = [
    { id: "bill-feb", dueDate: "2026-03-05T03:00:00.000Z", billClosingDate: "2026-02-26T03:00:00.000Z", totalAmount: 900, payments: [{ id: "p1", paymentDate: "2026-03-05T03:00:00.000Z", amount: 900 }] },
    { id: "bill-mar", dueDate: "2026-04-05T03:00:00.000Z", billClosingDate: "2026-03-28T03:00:00.000Z", totalAmount: 1180, payments: [] },
  ];
  const inv: PluggyInvestment[] = [
    { id: "inv-1", itemId: "item-sic", type: "FIXED_INCOME", subtype: "CDB", name: "CDB 110%", code: null, balance: 15000.25, status: "ACTIVE" },
    { id: "inv-2", itemId: "item-sic", type: "MUTUAL_FUND", subtype: null, name: "Fundo resgatado", code: null, balance: 0, status: "TOTAL_WITHDRAWAL" },
  ];
  return {
    items: { "item-sic": sic, "item-nu": nu },
    accounts: { "item-sic": [cc, card], "item-nu": [nuAcc] },
    txs: { "acc-cc": ccTxs, "acc-card": cardTxs, "acc-nu": nuTxs },
    bills: { "acc-card": bills },
    investments: { "item-sic": inv, "item-nu": [] },
    failures: {},
    calls: [],
    validKeys: new Set(),
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function page<T>(all: T[], url: URL, size: number) {
  const p = Number(url.searchParams.get("page") ?? 1);
  const totalPages = Math.max(1, Math.ceil(all.length / size));
  return { results: all.slice((p - 1) * size, p * size), page: p, total: all.length, totalPages };
}

export function fakeFetch(s: FakeState) {
  let keyN = 0;
  return async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const path = url.pathname;
    s.calls.push(`${init?.method ?? "GET"} ${path}${url.search}`);
    const forced = s.failures[path]?.shift();
    if (forced) return json({ message: "forçado" }, forced);
    if (path === "/auth") {
      const body = JSON.parse(String(init?.body));
      if (body.clientId !== "id" || body.clientSecret !== "secret") return json({ message: "bad" }, 403);
      const k = `key-${++keyN}`;
      s.validKeys.add(k);
      return json({ apiKey: k });
    }
    const key = (init?.headers as Record<string, string>)?.["X-API-KEY"];
    if (!key || !s.validKeys.has(key)) return json({ message: "unauthorized" }, 401);
    const size = s.pageSize ?? 500;
    let m: RegExpMatchArray | null;
    if ((m = path.match(/^\/items\/(.+)$/))) return s.items[m[1]!] ? json(s.items[m[1]!]) : json({}, 404);
    if (path === "/accounts") return json(page(s.accounts[url.searchParams.get("itemId")!] ?? [], url, size));
    // Como a API real hoje: o endpoint por página foi desligado e o /v2 pagina por cursor.
    if (path === "/transactions") return json({ message: "This endpoint is deprecated. Use GET /v2/transactions with cursor pagination instead.", code: 410 }, 410);
    if (path === "/v2/transactions") {
      if (url.searchParams.has("from") || url.searchParams.has("to")) return json({ message: "Query parameters 'from', 'to' are not accepted by this endpoint", code: 400 }, 400);
      const from = url.searchParams.get("dateFrom")!;
      const to = url.searchParams.get("dateTo")!;
      const all = (s.txs[url.searchParams.get("accountId")!] ?? []).filter((t) => t.date.slice(0, 10) >= from && t.date.slice(0, 10) <= to);
      const start = url.searchParams.has("after") ? Number(Buffer.from(url.searchParams.get("after")!, "base64").toString()) : 0;
      const results = all.slice(start, start + size);
      const more = start + size < all.length;
      const q = new URLSearchParams({ accountId: url.searchParams.get("accountId")!, dateFrom: from, dateTo: to, after: Buffer.from(String(start + size)).toString("base64") });
      return json({ results, next: more ? `?${q}` : null });
    }
    if (path === "/bills") return json(page(s.bills[url.searchParams.get("accountId")!] ?? [], url, size));
    if (path === "/investments") return json(page(s.investments[url.searchParams.get("itemId")!] ?? [], url, size));
    const it = /^\/investments\/([^/]+)\/transactions$/.exec(path);
    if (it) return json(page(s.investmentTxs?.[decodeURIComponent(it[1]!)] ?? [], url, size));
    return json({ message: "not found" }, 404);
  };
}
