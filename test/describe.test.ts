import { describe, expect, it } from "vitest";
import { describeLabel, describeTx, shortAccountName } from "../src/ledger/describe.js";

const cases: [string, string, string | null][] = [
  ["COMPRA DEBITO MASTER CASA DO QUEIJO           CIDADE EXEMPLBR", "Casa do Queijo", "Débito"],
  ["COMPRA DEBITO MASTER SupermercadosBom         CIDADE EXEMPLBR", "Supermercados Bom", "Débito"],
  ["COMPRA DEBITO MASTER 12 345 678 ANA DA C     CIDADE B     BR", "Ana", "Débito"],
  ["COMPRA DEBITO MASTER MIRANTE RESTAURANTE E    CIDADE C     BR", "Mirante Restaurante", "Débito"],
  ["COMPRA DEBITO MASTER XY ARENA JOGOS LTDA      CIDADE D     BR", "XY Arena Jogos", "Débito"],
  ["COMPRA DEBITO MASTER", "Compra no débito", "Débito"],
  ["CARTAO DEBITO|POSTO REDE EXEMPLO 38 - BR", "Posto Rede Exemplo 38", "Débito"],
  ["CARTAO DEBITO|IFD*KING S BOM LANCHES - BR", "King S Bom Lanches", "Débito"],
  ["Compra no débito|MERCEARIA CENTRAL LTD", "Mercearia Central", "Débito"],
  ["PAGAMENTO PIX 12345678909 MARIA ALVES SOUZA", "Maria Alves Souza", "Pix enviado"],
  ["PAGAMENTO PIX|98765432100 JOAO FERNANDES LIMA", "João Fernandes Lima", "Pix enviado"],
  ["RECEBIMENTO PIX|11222333000181 PEDRO OLIVEIRA DA COSTA 11144477735", "Pedro Oliveira da Costa", "Pix recebido"],
  ["Transferência Recebida|EMPRESA EXEMPLO COMERCIO INTERNACIONAL LTDA", "Empresa Exemplo Comércio Internacional", "Transferência recebida"],
  ["CARTAO DEBITO|POSTOFLEX - BR", "Posto Flex", "Débito"],
  ["CARTAO DEBITO|NH COMERCIO DE COSMETI - BR", "NH Comércio de Cosméticos", "Débito"],
  ["CARTAO DEBITO|BW COMERCIO DE ALIMENT - BR", "BW Comércio de Alimentos", "Débito"],
  ["DEBITO CONVENIOS 11444777000161 SEGURADORA EXEMPLO-PREVIDENCIA ID 10000001", "Seguradora Exemplo-previdencia", "Débito automático"],
  ["DEBITO AUTOMATICO - 11444777000161 SEGURADORA EXEMPLO", "Seguradora Exemplo", "Débito automático"],
  ["PAGAMENTO DE FATURA CARTAO CREDITO VIA DEBITO - SICREDI EXEMPLO RS - 00001", "Fatura do cartão", "Pagamento"],
  ["APLICAÇÃO SICREDINVEST - 1AB0C0000X000000000000001", "Aplicação", "Investimento"],
  ["DEB TRANSF CC/CI", "Para a conta de investimento", "Investimento"],
  ["CHEQUE ESPECIAL-IOF", "IOF do cheque especial", "Tarifa"],
  ["ANTHROPIC* CLAUDE SUB", "Anthropic Claude Sub", null],
  ["APPLE.COM/BILL", "Apple", null],
  ["UT100000000000000000000000000000001", "Lançamento sem descrição", null],
  ["PIX RECEBIDO SALARIO", "Salário", "Pix recebido"],
];

describe("descrição legível", () => {
  it.each(cases)("%s", (raw, title, method) => {
    expect(describeTx(raw)).toEqual({ title, method });
  });
  it("rótulo agendado mantém o sufixo", () => {
    expect(describeLabel("DEBITO AUTOMATICO - 11444777000161 SEGURADORA EXEMPLO (cartão)")).toBe("Seguradora Exemplo (cartão)");
  });
});

describe("nome curto de conta", () => {
  const accounts = [
    { id: "s", name: "Sicredi", type: "savings" },
    { id: "c", name: "Sicredi", type: "checking" },
    { id: "k", name: "Mastercard Gold Múltiplo", type: "credit_card" },
    { id: "n", name: "Nu Pagamentos S.A. - Instituição de Pagamento (Conta Pré-paga)", type: "checking" },
  ];
  const sicredi = { name: "Sicredi", accountIds: ["s", "c", "k"] };
  const nu = { name: "Nu Pagamentos", accountIds: ["n"] };
  it("distingue corrente e poupança do mesmo banco e encurta o resto", () => {
    expect(shortAccountName(accounts[0]!, sicredi, accounts)).toBe("Sicredi poupança");
    expect(shortAccountName(accounts[1]!, sicredi, accounts)).toBe("Sicredi conta");
    expect(shortAccountName(accounts[2]!, sicredi, accounts)).toBe("Cartão Sicredi");
    expect(shortAccountName(accounts[3]!, nu, accounts)).toBe("Nubank");
  });
});

describe("texto já legível", () => {
  it("mantém a caixa de rótulos escritos para gente e tira S/A", () => {
    expect(describeLabel("Receita avulsa (empresa exemplo)")).toBe("Receita avulsa (empresa exemplo)");
    expect(describeTx("FACILITE S/A").title).toBe("Facilite");
  });
});
