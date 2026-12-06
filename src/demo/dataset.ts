/**
 * Conjunto de dados de demonstração, determinístico (semente fixa). Seis meses de uma pessoa com
 * conta corrente, poupança, cartão, investimentos e uma segunda conta digital. Não é dado real.
 * Inclui de propósito os casos difíceis: fatura paga pela conta, transferências, aplicações,
 * estorno, compra parcelada e um par de PIX ambíguo.
 */
import { parseCents, type Cents } from "../domain/money.js";
import { addDays, addMonths, diffDays, eachDay, type ISODate } from "../domain/dates.js";
import type { Account, CardBill, Tx } from "../domain/types.js";
import type { ScheduledItem } from "../engines/projection.js";
import type { LedgerData } from "./pipeline.js";

export type DemoData = LedgerData;

const c = parseCents;

function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export function buildDemoData(today: ISODate = "2026-12-04"): DemoData {
  const rand = rng(20260601);
  const between = (lo: number, hi: number) => BigInt(Math.round((lo + rand() * (hi - lo)) * 100));
  const start: ISODate = "2026-06-01";
  const end = addDays(today, -1);
  const txs: Tx[] = [];
  let n = 0;
  const add = (accountId: string, date: ISODate, amount: Cents, description: string, extra: Partial<Tx> = {}) => {
    if (date < start || date > end) return;
    n++;
    txs.push({ id: `d${n}`, accountId, externalId: `x${n}`, date, amount, description, kind: "unclassified", ...extra });
  };

  const accounts: Account[] = [
    { id: "cc", type: "checking", name: "Conta corrente" },
    { id: "sv", type: "savings", name: "Poupança" },
    { id: "card", type: "credit_card", name: "Cartão Black" },
    { id: "inv", type: "investment", name: "Investimentos" },
    { id: "nu", type: "checking", name: "Conta digital" },
  ];
  const institutions: DemoData["institutions"] = [
    { id: "sicredi", name: "Sicredi", accountIds: ["cc", "sv", "card", "inv"] },
    { id: "nubank", name: "Nubank", accountIds: ["nu"] },
  ];
  const opening: Record<string, Cents> = { cc: c("4200"), sv: c("8000"), card: 0n, inv: c("15000"), nu: c("600") };

  // Mensais fixos e movimentações entre contas.
  for (let m = 0; m < 7; m++) {
    const month = addMonths(start, m).slice(0, 8);
    const d = (day: number) => `${month}${String(day).padStart(2, "0")}`;
    add("cc", d(5), c("6800"), "PIX RECEBIDO SALARIO");
    add("cc", d(6), -c("600"), "TED MESMA TITULARIDADE");
    add("sv", d(6), c("600"), "TED RECEBIDA");
    add("cc", d(7), -c("800"), "APLICACAO RDB");
    add("inv", d(7), c("800"), "APLICACAO RDB");
    add("cc", d(10), -c("1900"), "ALUGUEL APTO 302");
    add("cc", d(12), -c("119.90"), "VIVO FIBRA");
    add("cc", d(15), -between(188, 232), "CELESC ENERGIA");
    add("cc", d(20), -c("200"), "PIX ENVIADO MESMA TITULARIDADE");
    add("nu", d(20), c("200"), "PIX RECEBIDO");
    add("card", d(3), -c("99.90"), "ACADEMIA FORMA");
    add("card", d(8), -c("21.90"), "SPOTIFY");
    add("card", d(17), -c("55.90"), "NETFLIX.COM");
    add("inv", d(28), between(110, 128), "RENDIMENTO CDB");
  }

  // Gasto variável diário no cartão e na conta digital.
  for (const day of eachDay(start, end)) {
    const r = rand();
    const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
    if (dow === 6) add("card", day, -between(180, 420), "SUPERMERCADO ANGELONI");
    if (r < 0.32) add("card", day, -between(32, 88), "IFOOD *RESTAURANTE");
    if (r > 0.9) add("card", day, -between(170, 250), "POSTO IPIRANGA");
    if (r > 0.45 && r < 0.6) add("card", day, -between(14, 46), "UBER *TRIP");
    if (r > 0.6 && r < 0.66) add("card", day, -between(25, 140), "DROGARIA CATARINENSE");
    if (r > 0.75 && r < 0.82) add("nu", day, -between(12, 60), "PADARIA PAO QUENTE");
  }

  // Estorno de uma compra.
  add("card", "2026-11-09", -c("349"), "MAGALU *LOJA");
  add("card", "2026-11-16", c("349"), "ESTORNO MAGALU *LOJA");

  // Compra parcelada: 4x de 320, duas já cobradas.
  add("card", "2026-10-15", -c("320"), "PNEUS JOINVILLE 01/04", { installmentNumber: 1, installmentTotal: 4 });
  add("card", "2026-11-15", -c("320"), "PNEUS JOINVILLE 02/04", { installmentNumber: 2, installmentTotal: 4 });

  // PIX ambíguo: duas saídas iguais no mesmo dia, uma só entrada.
  add("cc", "2026-11-22", -c("150"), "PIX ENVIADO");
  add("cc", "2026-11-22", -c("150"), "PIX ENVIADO");
  add("nu", "2026-11-22", c("150"), "PIX RECEBIDO");

  // Faturas: ciclo fecha no dia 28, vence no dia 5 do mês seguinte, paga pela conta corrente.
  const bills: CardBill[] = [];
  let prevClose = addDays(start, -1);
  for (let m = 0; ; m++) {
    const close = `${addMonths(start, m).slice(0, 8)}28`;
    if (close > end) break;
    const due = `${addMonths(start, m + 1).slice(0, 8)}05`;
    const total = -txs
      .filter((t) => t.accountId === "card" && t.date > prevClose && t.date <= close && t.description !== "PAGAMENTO RECEBIDO")
      .reduce((s, t) => s + t.amount, 0n);
    const id = `bill-${close.slice(0, 7)}`;
    bills.push({ id, accountId: "card", closingDate: close, dueDate: due, total });
    add("cc", due, -total, "PAGAMENTO FATURA CARTAO");
    add("card", due, total, "PAGAMENTO RECEBIDO");
    prevClose = close;
  }
  const lastClose = bills.at(-1)!.closingDate!;
  const cardNextDueDate = `${addMonths(lastClose, 2).slice(0, 8)}05`;

  const futureInstallments: ScheduledItem[] = [
    { id: "inst-3", date: cardNextDueDate, amount: -c("320"), label: "Pneus 3/4", certain: true },
    { id: "inst-4", date: addMonths(cardNextDueDate, 1), amount: -c("320"), label: "Pneus 4/4", certain: true },
  ];

  txs.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  if (diffDays(start, today) < 30) throw new Error("demo precisa de pelo menos 30 dias");
  return {
    today,
    lastSyncAt: `${end}T06:12:00-03:00`,
    dataAsOf: end,
    accounts,
    institutions,
    opening,
    openingDate: start,
    txs,
    bills,
    cards: [{ accountId: "card", nextDueDate: cardNextDueDate }],
    futureInstallments,
    reserve: c("10000"),
    monthlyNetIncome: c("6800"),
    fixedIncomes: [],
    oneOffTxIds: [],
    oneOffIncomes: [],
    // Na demo, o salário já foi confirmado pelo usuário; o resto aguarda confirmação.
    confirmedRecurrenceKeys: ["income|d:pix recebido salario"],
    warnings: [],
  };
}
