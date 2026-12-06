import { describe, expect, it } from "vitest";
import { openDb, readSchema, tablesOf } from "../src/db/db.js";
import { deriveKey, dumpDb, gitBlobSha, restoreDb, saltOf, seal, unseal } from "../src/vault/vault.js";
import { mutationFor } from "../src/server/mutations.js";
import { createHash } from "node:crypto";

describe("cofre", () => {
  it("criptografa, recusa frase errada e devolve o mesmo banco", async () => {
    const tables = tablesOf(await readSchema());
    const db = await openDb(undefined, "");
    await db.query("INSERT INTO app_setting (key, value) VALUES ('reserve_cents', '123456')");
    await db.query("INSERT INTO sync_run (started_at, ok) VALUES (now(), true), (now(), true)");
    const k = await deriveKey("uma frase longa de teste com palavras");
    const file = await seal(k, await dumpDb(db, tables));
    expect(new TextDecoder().decode(file.slice(0, 4))).toBe("CFO1");
    expect(new TextDecoder().decode(file)).not.toContain("reserve_cents");

    const wrong = await deriveKey("outra frase qualquer bem comprida", saltOf(file));
    await expect(unseal(wrong, file)).rejects.toThrow(/Frase-senha errada/);
    const tampered = file.slice();
    tampered[tampered.length - 1]! ^= 1;
    await expect(unseal(k, tampered)).rejects.toThrow(/Frase-senha errada/);

    const back = await openDb(undefined, "");
    const again = await deriveKey("uma frase longa de teste com palavras", saltOf(file));
    await restoreDb(back, tables, await unseal(again, file));
    const { rows } = await back.query<{ value: unknown }>("SELECT value FROM app_setting WHERE key = 'reserve_cents'");
    expect(rows[0]!.value).toBe(123456);
    // A sequência continua depois dos ids copiados.
    const ins = await back.query<{ id: string }>("INSERT INTO sync_run (started_at) VALUES (now()) RETURNING id::text");
    expect(Number(ins.rows[0]!.id)).toBe(3);
    await db.close();
    await back.close();
  }, 30_000);

  it("calcula o sha de blob igual ao do git", async () => {
    const bytes = new TextEncoder().encode("abc\n");
    const want = createHash("sha1").update("blob 4\0abc\n").digest("hex");
    expect(await gitBlobSha(bytes)).toBe(want);
  });

  it("valida as edições antes de rodar", () => {
    expect(mutationFor("/api/ledger", {})).toBeNull();
    expect(mutationFor("/api/transactions/kind", { txId: 1 })).toEqual({ error: expect.stringContaining("txId") });
    expect(typeof mutationFor("/api/goals", { id: "g", remove: true })).toBe("function");
  });
});

describe("reserva pela tela", () => {
  it("grava em centavos e recusa valor inválido", async () => {
    const db = await openDb(undefined, "");
    expect(mutationFor("/api/settings/reserve", { amount: "-5" })).toHaveProperty("error");
    expect(mutationFor("/api/settings/reserve", { amount: 1000 })).toHaveProperty("error");
    const job = mutationFor("/api/settings/reserve", { amount: "100000" });
    if (typeof job !== "function") throw new Error("deveria aceitar");
    await job(db);
    const { loadLedgerData } = await import("../src/data/load.js");
    const data = await loadLedgerData(db);
    expect(data.reserve).toBe(100000n);
    expect(data.warnings.some((w) => w.startsWith("Reserva mínima não definida"))).toBe(false);
    await db.close();
  }, 30_000);
});
