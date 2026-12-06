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
    expect(await lookupCnpj("42591651000143", async () => new Response("", { status: 500 }))).toBeNull();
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
