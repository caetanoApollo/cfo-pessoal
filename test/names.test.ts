import { describe, expect, it } from "vitest";
import { cnpjOf, isValidCnpj, lookupCnpj } from "../src/ingest/cnpj.js";
import { displayName, nameKey } from "../src/ledger/names.js";

describe("CNPJ", () => {
  it("valida dígitos e acha na descrição, sem confundir com CPF", () => {
    expect(isValidCnpj("42591651000143")).toBe(true);
    expect(isValidCnpj("42591651000144")).toBe(false);
    expect(cnpjOf({ description: "PAGAMENTO PIX|11222333000181 ASSOCIACAO EXEMPLO" })).toBe("11222333000181");
    expect(cnpjOf({ description: "PIX ENVIADO|11.444.777/0001-61 POSTO" })).toBe("11444777000161");
    expect(cnpjOf({ description: "PAGAMENTO PIX 12345678909 MARIA ALVES" })).toBeNull();
    expect(cnpjOf({ description: "MC DONALDS", merchantCnpj: "42591651000143" })).toBe("42591651000143");
  });

  it("lê o nome fantasia da BrasilAPI e trata 404 e falha", async () => {
    const ok = async () => new Response(JSON.stringify({ nome_fantasia: "MC DONALDS", razao_social: "ARCOS DOURADOS" }), { status: 200 });
    expect(await lookupCnpj("42591651000143", ok)).toMatchObject({ fantasia: "MC DONALDS", razao: "ARCOS DOURADOS" });
    expect(await lookupCnpj("42591651000143", async () => new Response("", { status: 404 }))).toMatchObject({ fantasia: null });
    expect(await lookupCnpj("42591651000143", async () => new Response("", { status: 500 }))).toEqual({ failed: "500" });
  });
});

describe("nome na tela", () => {
  const t = { merchantId: null, description: "PAGAMENTO PIX|42591651000143 ARCOS DOURADOS COMERCIO DE ALIMENTOS SA", merchantName: null, merchantCnpj: null };
  it("usuário, depois nome fantasia, depois Pluggy, depois a descrição", () => {
    expect(displayName(t)).toBe("Arcos Dourados Comércio de Alimentos");
    expect(displayName({ ...t, merchantName: "McDonald's" })).toBe("McDonald's");
    expect(displayName(t, {}, { "42591651000143": "MC DONALDS" })).toBe("MC Donalds");
    expect(displayName(t, { [nameKey(t)]: "McDonald's do centro" }, { "42591651000143": "MC DONALDS" })).toBe("McDonald's do centro");
  });
});

describe("resolveCnpjNames com falhas", async () => {
  const { openDb } = await import("../src/db/db.js");
  const { resolveCnpjNames, retryAfterMs } = await import("../src/ingest/cnpj.js");
  const repo = await import("../src/db/repo.js");
  it("espera depois de falhar e não repete a consulta no sync seguinte", async () => {
    const db = await openDb(undefined, "");
    await db.query("INSERT INTO institution (id, name) VALUES ('i','Banco')");
    await db.query("INSERT INTO connection (id, institution_id, pluggy_item_id, status) VALUES ('c','i','c','UPDATED')");
    await db.query("INSERT INTO account (id, connection_id, type, name) VALUES ('a','c','checking','Conta')");
    await db.query(
      "INSERT INTO ledger_transaction (id, account_id, external_id, date, amount_cents, raw_description, kind) VALUES ('t','a','t','2026-12-01',-1000,'PIX 42.591.651/0001-43 LOJA','expense')",
    );
    let calls = 0;
    const fail = async () => (calls++, new Response("", { status: 403 }));
    const t0 = new Date("2026-12-06T10:00:00Z");
    const r1 = await resolveCnpjNames(db, { fetch: fail, now: t0, sleep: async () => {} });
    expect(r1.failed).toEqual({ "403": 1 });
    const r2 = await resolveCnpjNames(db, { fetch: fail, now: new Date(t0.getTime() + 3_600_000), sleep: async () => {} });
    expect(r2.looked).toBe(0);
    expect(r2.waiting).toBe(1);
    const ok = async () => Response.json({ nome_fantasia: "LOJA EXEMPLO", razao_social: "EXEMPLO LTDA" });
    const r3 = await resolveCnpjNames(db, { fetch: ok, now: new Date(t0.getTime() + retryAfterMs(1)), sleep: async () => {} });
    expect(r3.found).toBe(1);
    expect(calls).toBe(1);
    expect(await repo.getSetting(db, "cnpj_failures")).toEqual({});
    await db.close();
  });

  it("o celular ignora a espera das recusas do GitHub (403) e acha o nome", async () => {
    const db = await openDb(undefined, "");
    await db.query("INSERT INTO institution (id, name) VALUES ('i','Banco')");
    await db.query("INSERT INTO connection (id, institution_id, pluggy_item_id, status) VALUES ('c','i','c','UPDATED')");
    await db.query("INSERT INTO account (id, connection_id, type, name) VALUES ('a','c','checking','Conta')");
    await db.query(
      "INSERT INTO ledger_transaction (id, account_id, external_id, date, amount_cents, raw_description, kind) VALUES ('t','a','t','2026-12-01',-1000,'PIX 42.591.651/0001-43 LOJA','expense')",
    );
    const t0 = new Date("2026-12-06T10:00:00Z");
    await resolveCnpjNames(db, { fetch: async () => new Response("", { status: 403 }), now: t0, sleep: async () => {} });
    const ok = async () => Response.json({ nome_fantasia: "LOJA EXEMPLO", razao_social: "EXEMPLO LTDA" });
    const later = new Date(t0.getTime() + 60_000);
    expect((await resolveCnpjNames(db, { fetch: ok, now: later, sleep: async () => {} })).looked).toBe(0);
    expect((await resolveCnpjNames(db, { fetch: ok, now: later, sleep: async () => {}, retryReasons: ["403"] })).found).toBe(1);
    await db.close();
  });
});
