import { describe, expect, it } from "vitest";
import { supersededConnections } from "../src/data/load.js";

describe("supersededConnections", () => {
  it("marca o item antigo do mesmo banco que parou de ser lido", () => {
    const s = supersededConnections([
      { id: "velho", institutionName: "Banco A", lastSyncAt: "2026-12-04T17:00:00Z" },
      { id: "novo", institutionName: "Banco A", lastSyncAt: "2026-12-06T02:00:00Z" },
      { id: "outro", institutionName: "Banco B", lastSyncAt: "2026-11-01T00:00:00Z" },
    ]);
    expect([...s]).toEqual(["velho"]);
  });
  it("mantém duas conexões do mesmo banco lidas juntas", () => {
    const s = supersededConnections([
      { id: "a", institutionName: "Banco A", lastSyncAt: "2026-12-06T02:00:00Z" },
      { id: "b", institutionName: "Banco A", lastSyncAt: "2026-12-05T22:00:00Z" },
    ]);
    expect(s.size).toBe(0);
  });
});
