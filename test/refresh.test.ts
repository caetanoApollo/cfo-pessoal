import { describe, expect, it } from "vitest";
import { openDb } from "../src/db/db.js";
import { getSetting } from "../src/db/repo.js";
import { PluggyError, type PluggyItem } from "../src/ingest/pluggy.js";
import { REFRESH_BLOCK_MS, SETTING_REFRESH, refreshItems } from "../src/ingest/refresh.js";

const T0 = Date.parse("2026-12-14T12:00:00Z");
const item = (id: string, status: PluggyItem["status"], minutesAgo: number): PluggyItem => ({
  id, connector: null, status, executionStatus: "SUCCESS", error: null, lastUpdatedAt: new Date(T0 - minutesAgo * 60_000).toISOString(),
});

function fakeClient(items: Record<string, PluggyItem>, patch: (id: string) => void) {
  const calls: string[] = [];
  return {
    calls,
    client: {
      item: async (id: string) => items[id]!,
      updateItem: async (id: string) => {
        calls.push(id);
        patch(id);
        return items[id]!;
      },
    },
  };
}

describe("pedido de atualização à Pluggy", () => {
  it("pede só para bancos lidos há mais de 50 minutos e espera terminar", async () => {
    const db = await openDb(undefined, "");
    const items = { a: item("a", "UPDATED", 120), b: item("b", "UPDATED", 10), c: item("c", "UPDATING", 120) };
    let t = T0;
    const f = fakeClient(items, (id) => (items[id as "a"] = { ...items[id as "a"], status: "UPDATING" }));
    const r = await refreshItems(db, f.client, ["a", "b", "c"], {
      now: () => t,
      sleep: async (ms) => {
        t += ms;
        items.a = { ...items.a, status: "UPDATED" };
      },
    });
    expect(f.calls).toEqual(["a"]);
    expect(r).toMatchObject({ asked: 1, skipped: 2, codes: { ok: 1 }, finished: 1, stillUpdating: 0 });
  });

  it("para de esperar no limite e deixa a leitura para a próxima rodada", async () => {
    const db = await openDb(undefined, "");
    const items = { a: item("a", "UPDATED", 120) };
    let t = T0;
    const f = fakeClient(items, () => (items.a = { ...items.a, status: "UPDATING" }));
    const r = await refreshItems(db, f.client, ["a"], { now: () => t, sleep: async (ms) => void (t += ms), maxWaitMs: 60_000 });
    expect(r.stillUpdating).toBe(1);
  });

  it("recusa 4xx bloqueia por um dia; 429 só pula a rodada", async () => {
    const db = await openDb(undefined, "");
    const items = { a: item("a", "UPDATED", 120), b: item("b", "UPDATED", 120) };
    const f = fakeClient(items, (id) => {
      throw new PluggyError("x", id === "a" ? 403 : 429);
    });
    const r = await refreshItems(db, f.client, ["a", "b"], { now: () => T0, sleep: async () => {} });
    expect(r.codes).toEqual({ "403": 1, "429": 1 });
    const st = await getSetting<{ blocked: Record<string, string> }>(db, SETTING_REFRESH);
    expect(Object.keys(st!.blocked)).toEqual(["a"]);
    expect(Date.parse(st!.blocked.a!)).toBe(T0 + REFRESH_BLOCK_MS);
    f.calls.length = 0;
    const again = await refreshItems(db, f.client, ["a", "b"], { now: () => T0 + 3600_000, sleep: async () => {} });
    expect(f.calls).toEqual(["b"]);
    expect(again.skipped).toBe(1);
  });
});
