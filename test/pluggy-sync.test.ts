import { describe, expect, it } from "vitest";
import { openDb } from "../src/db/db.js";
import * as repo from "../src/db/repo.js";
import { PluggyClient, pluggyDate } from "../src/ingest/pluggy.js";
import { runSync } from "../src/ingest/job.js";
import { loadLedgerData, SETTING_RESERVE } from "../src/data/load.js";
import { buildDashboard } from "../src/demo/pipeline.js";
import { monthTotals } from "../src/ledger/metrics.js";
import { parseCents } from "../src/domain/money.js";
import { fakeFetch, initialState, type FakeState } from "./fake-pluggy.js";

const NOW = new Date("2026-03-31T15:00:00-03:00");
const c = parseCents;

async function setup(state: FakeState = initialState()) {
  const db = await openDb();
  const client = new PluggyClient("id", "secret", { fetch: fakeFetch(state), sleep: async () => {} });
  const sync = (now = NOW) => runSync({ db, client, itemIds: ["item-sic", "item-nu"], now });
  return { db, state, client, sync };
}

describe("datas da Pluggy", () => {
  it("meia-noite UTC é data pura; outros horários viram o dia em São Paulo", () => {
    expect(pluggyDate("2026-03-05T00:00:00.000Z")).toBe("2026-03-05");
    expect(pluggyDate("2026-03-05T03:00:00.000Z")).toBe("2026-03-05");
    expect(pluggyDate("2026-03-21T02:30:00.000Z")).toBe("2026-03-20");
    expect(pluggyDate("2026-03-05")).toBe("2026-03-05");
  });
});

describe("sincronização com o MeuPluggy", () => {
  it("grava contas, saldos, faturas, investimentos e o ledger reconciliado", async () => {
    const { db, sync } = await setup();
    const r = await sync();
    expect(r.items.every((i) => i.ok)).toBe(true);
    expect(r.items[0]!.skippedPending).toBe(1);

    const txs = await repo.loadTxs(db);
    const by = (ext: string) => txs.find((t) => t.externalId === ext)!;
    expect(by("card-night").date).toBe("2026-03-20");
    expect(by("card-night").amount).toBe(c("-120"));
    expect(by("cc-bill-feb").kind).toBe("card_payment");
    expect(by("card-pay-feb").kind).toBe("card_payment");
    expect(by("cc-pix-nu").kind).toBe("transfer_internal"); // entre bancos diferentes
    expect(by("nu-pix-in").kind).toBe("transfer_internal");
    expect(by("card-refund").refundOfId).toBe(by("card-buy").id);
    expect(by("card-tv-2").billId).toBe("px:bill-mar");
    expect(txs.some((t) => t.externalId === "card-pending")).toBe(false);

    const bal = await repo.loadLatestBalances(db);
    expect(bal.get("acc-card")!.balance).toBe(c("-1480"));
    expect(bal.get("inv:item-sic")!.balance).toBe(c("15000.25"));
    const bills = await repo.loadBills(db);
    expect(bills.find((b) => b.id === "px:bill-feb")!.paidAt).toBe("2026-03-05");
    expect(bills.find((b) => b.id === "px:bill-mar")!.paidAt).toBeNull();

    // Fatura e transferência não entram na despesa de março.
    const mar = monthTotals(txs, "2026-03");
    const naive = txs.filter((t) => t.date.startsWith("2026-03") && t.amount < 0n).reduce((s, t) => s - t.amount, 0n);
    expect(naive - mar.spent).toBe(c("900") + c("300") + c("200"));
    expect(r.cards[0]).toMatchObject({ bankDebt: c("1480"), openBills: c("1180") });
    await db.close();
  });

  it("é idempotente: a segunda leitura igual não muda nada", async () => {
    const { db, sync } = await setup();
    await sync();
    const before = await repo.loadTxs(db);
    const r2 = await sync(new Date("2026-03-31T18:00:00-03:00"));
    expect(r2.inserted).toBe(0);
    expect(r2.updated).toBe(0);
    expect(r2.markedRemoved).toBe(0);
    expect(await repo.loadTxs(db)).toEqual(before);
    await db.close();
  });

  it("marca como removida a transação que sumiu da origem e preserva a categoria do usuário", async () => {
    const { db, state, sync } = await setup();
    await sync();
    await db.query("UPDATE ledger_transaction SET category_id = NULL WHERE id = 'px:card-buy'");
    await db.query("INSERT INTO category (id, name, type) VALUES ('livros','Livros','variable')");
    await db.query("UPDATE ledger_transaction SET category_id = 'livros' WHERE id = 'px:card-buy'");
    state.txs["acc-cc"] = state.txs["acc-cc"]!.filter((t) => t.id !== "cc-rent-2");
    const r = await sync();
    expect(r.markedRemoved).toBe(1);
    const txs = await repo.loadTxs(db);
    expect(txs.find((t) => t.externalId === "cc-rent-2")!.removedAt).not.toBeNull();
    expect(txs.find((t) => t.externalId === "card-buy")!.categoryId).toBe("livros");
    await db.close();
  });

  it("leitura vazia inesperada não apaga o histórico", async () => {
    const { db, state, sync } = await setup();
    await sync();
    state.txs["acc-cc"] = [];
    const r = await sync();
    expect(r.markedRemoved).toBe(0);
    expect(r.warnings.some((w) => w.includes("voltou vazia"))).toBe(true);
    await db.close();
  });

  it("conexão desatualizada lê os dados mas não marca remoções", async () => {
    const { db, state, sync } = await setup();
    await sync();
    state.items["item-sic"]!.status = "OUTDATED";
    state.txs["acc-cc"] = state.txs["acc-cc"]!.filter((t) => t.id !== "cc-rent-2");
    const r = await sync();
    expect(r.markedRemoved).toBe(0);
    expect(r.warnings.some((w) => w.includes("OUTDATED"))).toBe(true);
    await db.close();
  });

  it("falha num item descarta só aquele item, depois de tentar de novo", async () => {
    const state = initialState();
    state.failures["/items/item-nu"] = [500, 500, 500, 500, 500];
    const { db, sync } = await setup(state);
    const r = await sync();
    expect(r.items.find((i) => i.itemId === "item-nu")!.ok).toBe(false);
    expect(r.items.find((i) => i.itemId === "item-sic")!.ok).toBe(true);
    expect(state.calls.filter((x) => x.includes("/items/item-nu")).length).toBe(5);
    const txs = await repo.loadTxs(db);
    expect(txs.some((t) => t.accountId === "acc-nu")).toBe(false);
    expect(txs.find((t) => t.externalId === "cc-pix-nu")!.kind).toBe("expense"); // sem a outra ponta, ainda
    await db.close();
  });

  it("percorre todas as páginas e se autentica de novo quando a chave expira", async () => {
    const state = initialState();
    state.pageSize = 7;
    const { db, sync } = await setup(state);
    await sync();
    state.validKeys.clear(); // chave expirada
    const r = await sync();
    expect(r.items.every((i) => i.ok)).toBe(true);
    expect(state.calls.filter((x) => x.startsWith("POST /auth")).length).toBe(2);
    // Terceira página por cursor numa mesma conta: duas chamadas com after=.
    const cursorCalls = state.calls.filter((x) => x.includes("/v2/transactions") && x.includes("after="));
    expect(new Set(cursorCalls).size).toBe(cursorCalls.length);
    const perAccount = new Map<string, number>();
    for (const c of cursorCalls) {
      const acc = new URL(c.split(" ")[1]!, "http://x").searchParams.get("accountId")!;
      perAccount.set(acc, (perAccount.get(acc) ?? 0) + 1);
    }
    expect([...perAccount.values()].some((n) => n >= 2)).toBe(true);
    const posted = Object.values(state.txs).flat().filter((t) => t.status !== "PENDING").length;
    expect((await repo.loadTxs(db)).length).toBe(posted);
    await db.close();
  });

  it("credencial errada falha com mensagem clara e não grava nada", async () => {
    const db = await openDb();
    const client = new PluggyClient("id", "errado", { fetch: fakeFetch(initialState()), sleep: async () => {} });
    const r = await runSync({ db, client, itemIds: ["item-sic"], now: NOW });
    expect(r.items[0]!.ok).toBe(false);
    expect(r.items[0]!.error).toMatch(/PLUGGY_CLIENT_ID/);
    expect(await repo.loadTxs(db)).toHaveLength(0);
    await db.close();
  });

  it("dados velhos geram aviso e não viram gasto zero", async () => {
    const { db, sync } = await setup();
    await sync();
    const fresh = buildDashboard(await loadLedgerData(db, NOW));
    const later = new Date("2026-04-20T12:00:00-03:00");
    const stale = await loadLedgerData(db, later);
    expect(stale.warnings[0]).toMatch(/desatualizados/);
    const d = buildDashboard(stale);
    // A previsão de gasto variável fica perto da de quando os dados eram novos (o último dia lido
    // entra no histórico), em vez de cair para zero pelos dias sem leitura.
    expect(Number(d.livre.variableTotal) / Number(fresh.livre.variableTotal)).toBeGreaterThan(0.9);
    expect(d.livre.variableTotal > 0n).toBe(true);
    await db.close();
  });
});

describe("autorização do MeuPluggy", () => {
  it("avisa 30 dias antes de expirar e explica a renovação quando expira", async () => {
    const state = initialState();
    state.items["item-sic"]!.consentExpiresAt = "2026-04-20T00:00:00.000Z";
    state.items["item-nu"]!.status = "LOGIN_ERROR";
    state.items["item-nu"]!.error = { code: "USER_AUTHORIZATION_EXPIRED", message: "expired" };
    state.txs["acc-nu"] = [];
    const { db, sync } = await setup(state);
    const r = await sync();
    expect(r.warnings.some((w) => w.startsWith("Sicredi: a autorização do MeuPluggy expira em 19 dia(s)"))).toBe(true);
    expect(r.warnings.some((w) => w.startsWith("Nubank: a autorização do MeuPluggy expirou"))).toBe(true);
    expect(r.markedRemoved).toBe(0);
    await db.close();
  });
});

describe("do banco sincronizado até a tela", () => {
  it("monta o painel com cartão, parcelas e reserva", async () => {
    const { db, sync } = await setup();
    await sync();
    await repo.setSetting(db, SETTING_RESERVE, c("2000").toString());
    const data = await loadLedgerData(db, NOW);
    expect(data.lastSyncAt).toBe("2026-03-31T08:00:00.000Z");
    const card = data.cards.find((x) => x.accountId === "acc-card")!;
    expect(card.nextDueDate).toBe("2026-05-05"); // um mês depois da última fatura fechada
    // Ciclo aberto: compras depois do fechamento de 28/03. Padaria de 45 em 29/03; a livraria de 200
    // foi estornada; o posto pendente ficou de fora.
    expect(card.unbilled).toBe(c("45"));
    // TV 2/4 está na fatura de abril; faltam 3/4 em maio e 4/4 em junho.
    expect(data.futureInstallments.map((i) => [i.label, i.date])).toEqual([
      ["LOJA TV 3/4", "2026-05-05"],
      ["LOJA TV 4/4", "2026-06-05"],
    ]);

    const d = buildDashboard(data);
    expect(d.built.input.liquidBalance).toBe(c("5820.50"));
    const cardItems = d.built.input.scheduled.filter((s) => s.id.startsWith("bill:") || s.id.startsWith("cycle:") || s.id.startsWith("inst:"));
    // Cada real do cartão aparece uma vez: fatura fechada, ciclo aberto e duas parcelas futuras.
    expect(cardItems.map((s) => [s.id.split(":")[0], s.date, -s.amount]).sort()).toEqual([
      ["bill", "2026-04-05", c("1180")],
      ["cycle", "2026-05-05", c("45")],
      ["inst", "2026-05-05", c("250")],
      ["inst", "2026-06-05", c("250")],
    ].sort());
    expect(d.worth.liabilities).toBe(c("1480"));
    expect(d.livre.free).toBe(d.livre.lowest.balance - c("2000"));
    await db.close();
  });
});

describe("nome do banco em itens do MeuPluggy", async () => {
  const { institutionName } = await import("../src/ingest/job.js");
  const item = (id: number, name: string) => ({ id: "i", connector: { id, name }, status: "UPDATED", executionStatus: "SUCCESS", error: null, lastUpdatedAt: null }) as const;
  const acc = (name: string, type: "BANK" | "CREDIT" = "BANK") => ({ id: "a", type, name, balance: 0 });
  it("usa o nome da conta bancária, sem razão social", () => {
    expect(institutionName(item(200, "MeuPluggy"), [acc("Nu Pagamentos S.A. - Instituição de Pagamento")])).toBe("Nu Pagamentos");
    expect(institutionName(item(200, "MeuPluggy"), [acc("Mastercard Gold Múltiplo", "CREDIT"), acc("Sicredi")])).toBe("Sicredi");
    expect(institutionName(item(200, "MeuPluggy"), [])).toBe("MeuPluggy");
    expect(institutionName(item(612, "Itaú"), [acc("Conta")])).toBe("Itaú");
  });
});

describe("lançamento espelhado entre contas do mesmo banco", () => {
  it("remove a cópia da poupança e mantém a transferência de sinais opostos", async () => {
    const state = initialState();
    const sav = { id: "acc-sav", itemId: "item-sic", type: "BANK" as const, subtype: "SAVINGS_ACCOUNT" as const, name: "Poupança", balance: 0 };
    state.accounts["item-sic"]!.push(sav);
    const raw = (id: string, acc: string, date: string, amount: number, type: "DEBIT" | "CREDIT", description: string) => ({ id, accountId: acc, date, amount, type, description, status: "POSTED" as const, category: null, creditCardMetadata: null });
    // Formato visto na Sicredi em 16/08: mesmo segundo, mesmo valor, mesma descrição.
    state.txs["acc-cc"]!.push(raw("cc-fat", "acc-cc", "2026-03-16T19:07:09.000Z", 812.08, "DEBIT", "PAGAMENTO DE FATURA CARTAO CREDITO VIA DEBITO"));
    state.txs["acc-cc"]!.push(raw("cc-cent", "acc-cc", "2026-03-16T19:09:00.000Z", 0.03, "CREDIT", "TRANSFERENCIA FULANO"));
    state.txs["acc-sav"] = [
      raw("sav-fat", "acc-sav", "2026-03-16T19:07:09.000Z", 812.08, "DEBIT", "PAGAMENTO DE FATURA CARTAO CREDITO VIA DEBITO"),
      raw("sav-cent", "acc-sav", "2026-03-16T19:09:00.000Z", 0.03, "DEBIT", "TRANSFERENCIA FULANO"),
    ];
    const db = await openDb();
    const client = new PluggyClient("id", "secret", { fetch: fakeFetch(state), sleep: async () => {} });
    const r = await runSync({ db, client, itemIds: ["item-sic", "item-nu"], now: NOW });
    const ids = (await repo.loadTxs(db)).map((t) => t.id);
    expect(ids).toContain("px:cc-fat");
    expect(ids).not.toContain("px:sav-fat");
    expect(ids).toEqual(expect.arrayContaining(["px:cc-cent", "px:sav-cent"]));
    expect(r.items.find((i) => i.itemId === "item-sic")!.mirrored).toBe(1);
    expect(r.warnings.some((w) => w.includes("repetido"))).toBe(true);
    await db.close();
  });
});
