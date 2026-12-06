import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { openDb } from "../src/db/db.js";
import { PluggyClient, type PluggyItem } from "../src/ingest/pluggy.js";
import { addItemId, knownItemIds, removeItemId } from "../src/ingest/items.js";
import { allowedHosts, isTrustedAppRequest } from "../src/server/guard.js";
import { createSyncScheduler, createWebhookHandler, verifyPluggySignature } from "../src/server/webhook.js";

const SECRET = "whsec_" + "ab".repeat(32);
const NOW = 1_795_000_000;
const ITEM = "a5c763cb-0952-457b-9936-630f79c5b016";

function signed(body: object, t = NOW, secret = SECRET) {
  const raw = Buffer.from(JSON.stringify(body));
  const v1 = createHmac("sha256", secret).update(`${t}.`).update(raw).digest("hex");
  return { raw, sig: `t=${t},v1=${v1}` };
}

describe("assinatura do webhook", () => {
  it("aceita a assinatura certa, inclusive com o segredo anterior durante a troca", () => {
    const { raw, sig } = signed({ a: 1 });
    expect(verifyPluggySignature(raw, sig, [SECRET], NOW)).toBe(true);
    expect(verifyPluggySignature(raw, sig, ["whsec_nova", SECRET], NOW)).toBe(true);
  });
  it("recusa corpo alterado, segredo errado, cabeçalho ausente ou malformado e assinatura velha", () => {
    const { raw, sig } = signed({ a: 1 });
    expect(verifyPluggySignature(Buffer.from('{"a":2}'), sig, [SECRET], NOW)).toBe(false);
    expect(verifyPluggySignature(raw, sig, ["whsec_outro"], NOW)).toBe(false);
    expect(verifyPluggySignature(raw, undefined, [SECRET], NOW)).toBe(false);
    expect(verifyPluggySignature(raw, "t=abc,v1=xyz", [SECRET], NOW)).toBe(false);
    expect(verifyPluggySignature(raw, sig, [SECRET], NOW + 5 * 60)).toBe(true);
    expect(verifyPluggySignature(raw, sig, [SECRET], NOW + 5 * 60 + 1)).toBe(false);
  });
});

function handlerDeps(item: Partial<PluggyItem> = {}) {
  const deps = {
    clientId: "client-1",
    secrets: [SECRET],
    fetchItem: vi.fn(async (id: string) => ({ id, status: "UPDATED", error: null, ...item }) as PluggyItem),
    addItem: vi.fn(async () => {}),
    removeItem: vi.fn(async () => {}),
    scheduleSync: vi.fn(),
    log: vi.fn(),
  };
  return { deps, handle: createWebhookHandler(deps) };
}

describe("tratamento do webhook", () => {
  const ev = (over: object = {}) => ({ event: "item/updated", eventId: "e1", clientId: "client-1", itemId: ITEM, triggeredBy: "SYNC", ...over });

  it("responde 401 sem assinatura válida e não faz nada", async () => {
    const { deps, handle } = handlerDeps();
    const { raw } = signed(ev());
    expect(handle(raw, "t=1,v1=" + "0".repeat(64), NOW)).toEqual({ status: 401 });
    expect(deps.fetchItem).not.toHaveBeenCalled();
  });

  it("relê o item na API, guarda e pede sincronização; o mesmo eventId vira no-op", async () => {
    const { deps, handle } = handlerDeps();
    const { raw, sig } = signed(ev());
    const r = handle(raw, sig, NOW);
    expect(r.status).toBe(200);
    expect(deps.fetchItem).not.toHaveBeenCalled(); // só depois de responder
    await r.after!();
    expect(deps.fetchItem).toHaveBeenCalledWith(ITEM);
    expect(deps.addItem).toHaveBeenCalledWith(ITEM);
    expect(deps.scheduleSync).toHaveBeenCalledTimes(1);
    const again = handle(raw, sig, NOW);
    expect(again).toEqual({ status: 200 });
  });

  it("ignora clientId de outra aplicação, evento desconhecido e itemId inválido", () => {
    const { deps, handle } = handlerDeps();
    for (const [i, e] of [ev({ clientId: "x", eventId: "a" }), ev({ event: "connector/status_updated", eventId: "b" }), ev({ itemId: "../x", eventId: "c" })].entries()) {
      const { raw, sig } = signed(e);
      const r = handle(raw, sig, NOW);
      expect(r.status, `caso ${i}`).toBe(200);
      expect(r.after, `caso ${i}`).toBeUndefined();
    }
    expect(deps.fetchItem).not.toHaveBeenCalled();
  });

  it("item/error também sincroniza, para o aviso de autorização aparecer; item/deleted tira da lista", async () => {
    const { deps, handle } = handlerDeps({ status: "LOGIN_ERROR", error: { code: "USER_AUTHORIZATION_EXPIRED", message: "" } });
    let s = signed(ev({ event: "item/error", eventId: "e2" }));
    await handle(s.raw, s.sig, NOW).after!();
    expect(deps.scheduleSync.mock.calls[0]![0]).toContain("USER_AUTHORIZATION_EXPIRED");
    s = signed(ev({ event: "item/deleted", eventId: "e3" }));
    await handle(s.raw, s.sig, NOW).after!();
    expect(deps.removeItem).toHaveBeenCalledWith(ITEM);
    expect(deps.fetchItem).toHaveBeenCalledTimes(1);
  });
});

describe("eventos de transação", () => {
  const ev = (over: object = {}) => ({ event: "transactions/created", eventId: "t1", clientId: "client-1", itemId: ITEM, accountId: "acc", ...over });
  it("transactions/created, updated e deleted pedem sincronização sem reler o item", async () => {
    const { deps, handle } = handlerDeps();
    for (const [i, name] of ["transactions/created", "transactions/updated", "transactions/deleted"].entries()) {
      const s = signed(ev({ event: name, eventId: `t${i}` }));
      const r = handle(s.raw, s.sig, NOW);
      expect(r.status).toBe(200);
      await r.after!();
    }
    expect(deps.scheduleSync).toHaveBeenCalledTimes(3);
    expect(deps.scheduleSync.mock.calls[0]![0]).toContain("transactions/created");
    expect(deps.fetchItem).not.toHaveBeenCalled();
  });
});

describe("fila de sincronização", () => {
  it("roda uma por vez e junta os pedidos feitos durante a execução numa só execução seguinte", async () => {
    let release!: () => void;
    let runs = 0;
    const run = vi.fn(() => {
      runs++;
      return runs === 1 ? new Promise<void>((r) => (release = r)) : Promise.resolve();
    });
    const q = createSyncScheduler(run, () => {});
    q.schedule("a");
    q.schedule("b");
    q.schedule("c");
    const waiting = q.now();
    release();
    await waiting;
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("proteção das rotas locais", () => {
  const hosts = allowedHosts(5173, "cfo.tail1234.ts.net");
  const h = (host: string, origin: string, type = "application/json") => ({ host, origin, "content-type": type });
  it("aceita o próprio app em 127.0.0.1, localhost e no host extra", () => {
    expect(isTrustedAppRequest(h("127.0.0.1:5173", "http://127.0.0.1:5173"), hosts)).toBe(true);
    expect(isTrustedAppRequest(h("localhost:5173", "http://localhost:5173", "application/json; charset=utf-8"), hosts)).toBe(true);
    expect(isTrustedAppRequest(h("cfo.tail1234.ts.net", "https://cfo.tail1234.ts.net"), hosts)).toBe(true);
  });
  it("recusa outro site, DNS rebinding, pedido sem Origin e corpo que não é JSON", () => {
    expect(isTrustedAppRequest(h("127.0.0.1:5173", "https://evil.example"), hosts)).toBe(false);
    expect(isTrustedAppRequest(h("evil.example:5173", "http://evil.example:5173"), hosts)).toBe(false);
    expect(isTrustedAppRequest({ host: "127.0.0.1:5173", "content-type": "application/json" }, hosts)).toBe(false);
    expect(isTrustedAppRequest(h("127.0.0.1:5173", "http://127.0.0.1:5173", "text/plain"), hosts)).toBe(false);
  });
});

describe("Connect Token e lista de itens", () => {
  it("manda as opções dentro de options e devolve o accessToken", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetch = async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith("/auth")) return new Response(JSON.stringify({ apiKey: "k" }), { status: 200 });
      return new Response(JSON.stringify({ accessToken: "ct" }), { status: 200 });
    };
    const c = new PluggyClient("id", "secret", { fetch, baseUrl: "https://api.test" });
    expect(await c.createConnectToken({ clientUserId: "cfo-pessoal" })).toBe("ct");
    const call = calls.find((x) => x.url.endsWith("/connect_token"))!;
    expect(call.init?.method).toBe("POST");
    expect(JSON.parse(String(call.init?.body))).toEqual({ options: { clientUserId: "cfo-pessoal" } });
    expect((call.init?.headers as Record<string, string>)["X-API-KEY"]).toBe("k");
  });

  it("soma os itens do .env com os guardados, sem repetir, e recusa id malformado", async () => {
    const db = await openDb();
    expect(await addItemId(db, ITEM)).toBe(true);
    expect(await addItemId(db, ITEM)).toBe(false);
    expect(await knownItemIds(db, [ITEM, "b5c763cb-0952-457b-9936-630f79c5b016"])).toHaveLength(2);
    await expect(addItemId(db, "nao-e-uuid")).rejects.toThrow();
    await removeItemId(db, ITEM);
    expect(await knownItemIds(db, [])).toEqual([]);
    await db.close();
  });
});
