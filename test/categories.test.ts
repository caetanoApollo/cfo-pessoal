import { describe, expect, it } from "vitest";
import { openDb } from "../src/db/db.js";
import * as repo from "../src/db/repo.js";
import { PluggyClient } from "../src/ingest/pluggy.js";
import { runSync } from "../src/ingest/job.js";
import { setCategory } from "../src/ledger/rebuild.js";
import { loadLedgerData } from "../src/data/load.js";
import { assignCategories, fromPluggyCategory, guessCategory } from "../src/ledger/categories.js";
import { ruleKey } from "../src/ledger/userKinds.js";
import { fakeFetch, initialState } from "./fake-pluggy.js";

const NOW = new Date("2026-03-31T15:00:00-03:00");

describe("categoria a partir do código da Pluggy", () => {
  it.each([
    ["19050001", "combustivel"],
    ["19050002", "carro"],
    ["19010000", "transporte"],
    ["11020000", "delivery"],
    ["11010000", "restaurantes"],
    ["10000000", "mercado"],
    ["07030001", "bem_estar"],
    ["09000000", "assinaturas"],
    ["200100000", "seguros"],
    ["05070000", "pix_pessoas"],
  ])("%s vira %s", (code, key) => expect(fromPluggyCategory(code)).toBe(key));

  it("sem código, usa o texto; sem pista, Outros", () => {
    expect(fromPluggyCategory(null)).toBeNull();
    expect(guessCategory("COMPRA DEBITO MASTER SUPERMERCADOS OSANA")).toBe("mercado");
    expect(guessCategory("XYZ 123")).toBe("outros");
  });

  it("Pix que a Pluggy chama de transferência vai para o ramo quando o texto mostra qual é", () => {
    const tx = (id: string, description: string) => ({ id, accountId: "a", externalId: id, date: "2026-03-01", amount: -1000n, description, kind: "expense" as const });
    const src = new Map([["p", "05070000"], ["q", "05070000"]]);
    const [posto, pessoa] = assignCategories([tx("p", "PAGAMENTO PIX POSTO REDE EXEMPLO"), tx("q", "PAGAMENTO PIX MARIA SOUZA")], src, [], {});
    expect(posto!.categoryId).toBe("combustivel");
    expect(pessoa!.categoryId).toBe("pix_pessoas");
  });
});

describe("correção de categoria", () => {
  it("uma transação, depois a regra para o destinatário inteiro, e volta ao automático", async () => {
    const db = await openDb();
    const client = new PluggyClient("id", "secret", { fetch: fakeFetch(initialState()), sleep: async () => {} });
    await runSync({ db, client, itemIds: ["item-sic", "item-nu"], now: NOW });
    const txs = await repo.loadTxs(db);
    const key = (id: string) => ruleKey(txs.find((t) => t.id === id)!);
    const t = txs.find((x) => x.kind === "expense" && txs.filter((y) => ruleKey(y) === ruleKey(x)).length > 1)!;
    const same = txs.filter((x) => ruleKey(x) === key(t.id)).map((x) => x.id);
    const cat = async (id: string) => (await loadLedgerData(db, NOW)).txs.find((x) => x.id === id)!.categoryId;

    await setCategory(db, { txId: t.id, category: "lazer", scope: "one" });
    expect(await cat(t.id)).toBe("lazer");
    expect(await cat(same.find((id) => id !== t.id)!)).not.toBe("lazer");

    const r = await setCategory(db, { txId: t.id, category: "educacao", scope: "same" });
    expect(r.changed).toBe(same.length);
    for (const id of same) expect(await cat(id)).toBe("educacao");

    await setCategory(db, { txId: t.id, category: null, scope: "same" });
    expect(await cat(t.id)).not.toBe("educacao");
    await expect(setCategory(db, { txId: t.id, category: "inventada", scope: "one" })).rejects.toThrow(/inválida/);
  });
});
