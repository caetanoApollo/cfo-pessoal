import { abs } from "../domain/money.js";
import { diffDays } from "../domain/dates.js";
import type { Account, CardBill, Tx } from "../domain/types.js";

export interface ReconcileOptions {
  /** Janela máxima entre as duas pontas de uma transferência entre contas próprias. */
  transferWindowDays: number;
  /** Janela em torno do vencimento (ou da data de pagamento) da fatura. */
  billWindowDays: number;
  /** Quanto tempo depois da compra um estorno ainda é associado a ela. */
  refundWindowDays: number;
  billPatterns: RegExp[];
  investmentPatterns: RegExp[];
  investmentYieldPatterns: RegExp[];
  refundPatterns: RegExp[];
}

export const DEFAULT_OPTIONS: ReconcileOptions = {
  transferWindowDays: 2,
  billWindowDays: 5,
  refundWindowDays: 120,
  billPatterns: [/fatura/i, /pagamento.{0,12}cart[aã]o/i, /pag.{0,6}fat/i, /cart[aã]o de cr[eé]dito/i],
  // "aplic." e "resg." abreviados e "transf cc/ci" (conta corrente para conta investimento) vêm da
  // Sicredi; conferidos contra a categoria de investimento da Pluggy em 701 lançamentos reais.
  investmentPatterns: [/aplica[cç][aã]o/i, /\baplic\./i, /resgate/i, /\bresg\./i, /\bcc\/ci\b/i, /\bci\/cc\b/i, /\brdb\b/i, /\bcdb\b/i, /\blci\b/i, /\blca\b/i, /tesouro/i],
  investmentYieldPatterns: [/rendimento/i, /provento/i, /dividendo/i, /\bjcp\b/i, /juros s\/ capital/i, /cupom/i],
  refundPatterns: [/estorno/i, /reembolso/i, /devolu[cç][aã]o/i, /chargeback/i, /cancelamento/i],
};

export interface Ambiguity {
  type: "transfer" | "card_payment" | "refund";
  txIds: string[];
  reason: string;
}

export interface ReconcileResult {
  txs: Tx[];
  bills: CardBill[];
  /** Casos em que mais de um par era igualmente plausível; ficam sem pareamento para revisão. */
  ambiguities: Ambiguity[];
  stats: Record<string, number>;
}

const matches = (patterns: RegExp[], text: string) => patterns.some((p) => p.test(text));

function normalizeWords(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4 && !["estorno", "compra", "debito", "credito", "pagamento", "parcela"].includes(w)),
  );
}

function shareWord(a: string, b: string): boolean {
  const wa = normalizeWords(a);
  for (const w of normalizeWords(b)) if (wa.has(w)) return true;
  return false;
}

/**
 * Nome da outra ponta num Pix ou TED ("RECEBIMENTO PIX|<CPF> NOME", "enviada pelo Pix|NOME").
 * null quando a descrição não traz nome.
 */
export function counterparty(description: string): string | null {
  const m = /(?:pix|recebida|enviada|ted|transfer[eê]ncia)[^|]*\|\s*(?:[\d.\/-]{11,18}\s+)?([^|]{3,})$/i.exec(description);
  return m ? m[1]!.trim() : null;
}

/** Escolhe o candidato de menor distância; devolve null se vazio e "ambiguous" se houver empate. */
function pickClosest<T>(cands: T[], dist: (c: T) => number): T | null | "ambiguous" {
  if (cands.length === 0) return null;
  let best = Infinity;
  let bestItems: T[] = [];
  for (const c of cands) {
    const d = dist(c);
    if (d < best) {
      best = d;
      bestItems = [c];
    } else if (d === best) bestItems.push(c);
  }
  return bestItems.length === 1 ? bestItems[0]! : "ambiguous";
}

/**
 * Reconciliação determinística e idempotente. Parte do zero a cada execução: tudo que não foi
 * fixado pelo usuário (kindLocked) ou removido na origem é reclassificado.
 *
 * Ordem (cada etapa só vê o que as anteriores não consumiram):
 * 1. pagamento de fatura, por fatura conhecida e depois por padrão de descrição
 * 2. pares de transferência entre contas próprias (par com cartão vira pagamento de fatura,
 *    par com conta de investimento vira movimento de investimento)
 * 3. movimentos de investimento por descrição e rendimentos
 * 4. estornos, ligados à compra original
 * 5. o que sobrou: saída é despesa, entrada é receita
 */
export function reconcile(
  accounts: Account[],
  input: Tx[],
  bills: CardBill[] = [],
  opts: Partial<ReconcileOptions> = {},
): ReconcileResult {
  const o: ReconcileOptions = { ...DEFAULT_OPTIONS, ...opts };
  const acc = new Map(accounts.map((a) => [a.id, a]));
  const typeOf = (t: Tx) => acc.get(t.accountId)?.type;
  const ambiguities: Ambiguity[] = [];
  const stats: Record<string, number> = {
    card_payment: 0,
    transfer_internal: 0,
    investment_move: 0,
    refund_linked: 0,
    refund_unlinked: 0,
  };

  const work: Tx[] = input.map((t) => {
    if (t.removedAt || t.kindLocked) return { ...t };
    return { ...t, kind: "unclassified", transferGroupId: null, billId: null, refundOfId: null };
  });
  const updatedBills: CardBill[] = bills.map((b) => ({ ...b }));

  const free = (t: Tx) => !t.removedAt && !t.kindLocked && t.kind === "unclassified";
  const groupId = (a: Tx, b?: Tx) => (b ? `tg_${[a.id, b.id].sort().join("_")}` : `tg_${a.id}`);

  const byAbs = (pred: (t: Tx) => boolean) => {
    const m = new Map<string, Tx[]>();
    for (const t of work) {
      if (!pred(t)) continue;
      const k = abs(t.amount).toString();
      (m.get(k) ?? m.set(k, []).get(k)!).push(t);
    }
    return m;
  };

  // 1a. Pagamento de fatura por fatura conhecida.
  const isCash = (t: Tx) => typeOf(t) === "checking" || typeOf(t) === "savings";
  for (const bill of [...updatedBills].sort((a, b) => a.dueDate.localeCompare(b.dueDate))) {
    if (bill.total <= 0n) continue;
    const anchor = bill.paidAt ?? bill.dueDate;
    const debits = work.filter(
      (t) => free(t) && isCash(t) && t.amount === -bill.total && Math.abs(diffDays(t.date, anchor)) <= o.billWindowDays,
    );
    const pick = pickClosest(debits, (t) => Math.abs(diffDays(t.date, anchor)));
    if (pick === "ambiguous") {
      ambiguities.push({ type: "card_payment", txIds: debits.map((t) => t.id), reason: `Fatura ${bill.id}: mais de um débito igualmente provável` });
      continue;
    }
    if (!pick) continue;
    const credits = work.filter(
      (t) => free(t) && t.accountId === bill.accountId && t.amount === bill.total && Math.abs(diffDays(t.date, pick.date)) <= o.billWindowDays,
    );
    const credit = pickClosest(credits, (t) => Math.abs(diffDays(t.date, pick.date)));
    const gid = groupId(pick, credit && credit !== "ambiguous" ? credit : undefined);
    for (const t of [pick, ...(credit && credit !== "ambiguous" ? [credit] : [])]) {
      t.kind = "card_payment";
      t.billId = bill.id;
      t.transferGroupId = gid;
      stats.card_payment!++;
    }
    bill.paymentTransactionId = pick.id;
    bill.paidAt = pick.date;
  }

  // 1b. Pagamento de fatura por descrição, quando não há fatura cadastrada.
  for (const t of work) {
    if (!free(t) || !isCash(t) || t.amount >= 0n || !matches(o.billPatterns, t.description)) continue;
    const credits = work.filter(
      (c) =>
        free(c) && typeOf(c) === "credit_card" && c.amount === -t.amount && Math.abs(diffDays(c.date, t.date)) <= o.billWindowDays,
    );
    const credit = pickClosest(credits, (c) => Math.abs(diffDays(c.date, t.date)));
    if (credit === "ambiguous") {
      ambiguities.push({ type: "card_payment", txIds: [t.id, ...credits.map((c) => c.id)], reason: "Pagamento de cartão com mais de um crédito igualmente provável" });
      continue;
    }
    const gid = groupId(t, credit ?? undefined);
    t.kind = "card_payment";
    t.transferGroupId = gid;
    stats.card_payment!++;
    if (credit) {
      credit.kind = "card_payment";
      credit.transferGroupId = gid;
      stats.card_payment!++;
    }
  }
  // Crédito de pagamento no cartão cujo débito não está nos dados.
  for (const t of work) {
    if (free(t) && typeOf(t) === "credit_card" && t.amount > 0n && /pagamento/i.test(t.description) && !matches(o.refundPatterns, t.description)) {
      t.kind = "card_payment";
      t.transferGroupId = groupId(t);
      stats.card_payment!++;
    }
  }

  // 2. Pares entre contas próprias: saída de uma conta, entrada igual em outra, até N dias.
  //
  // Valor e data iguais não bastam: um Pix pago a uma pessoa e outro recebido de outra, no mesmo
  // valor e dia, não são transferência. Quando as duas pontas trazem nome, o par só vale se os
  // nomes se parecem ou se um deles é seu. "Seu" é o nome que recebe de você em mais de um par
  // candidato (o titular, ou a empresa que paga o titular), ou que aparece igual nas duas pontas.
  const selfNames: string[] = [];
  {
    const seen = new Map<string, number>();
    const outs0 = byAbs((t) => free(t) && t.amount < 0n);
    const ins0 = byAbs((t) => free(t) && t.amount > 0n);
    for (const [key, outList] of outs0) {
      const inList = ins0.get(key);
      if (!inList) continue;
      for (const a of outList) {
        const na = counterparty(a.description);
        if (!na) continue;
        const cands = inList.filter((p) => p.accountId !== a.accountId && Math.abs(diffDays(p.date, a.date)) <= o.transferWindowDays);
        if (cands.length === 0) continue;
        seen.set(na, (seen.get(na) ?? 0) + 1);
        if (cands.some((p) => { const nb = counterparty(p.description); return nb !== null && shareWord(na, nb); })) selfNames.push(na);
      }
    }
    for (const [n, c] of seen) if (c >= 2) selfNames.push(n);
    // O que você já marcou como transferência entre suas contas ensina quem é você.
    for (const t of work) {
      // Só a saída: na entrada o nome é de quem mandou, que pode ser outra pessoa.
      if (!t.kindLocked || t.kind !== "transfer_internal" || t.removedAt || t.amount >= 0n) continue;
      const n = counterparty(t.description);
      if (n) selfNames.push(n);
    }
  }
  const isSelf = (n: string) => selfNames.some((s) => shareWord(s, n));
  const plausiblePair = (x: Tx, y: Tx) => {
    const nx = counterparty(x.description);
    const ny = counterparty(y.description);
    return !nx || !ny || shareWord(nx, ny) || isSelf(nx) || isSelf(ny);
  };

  for (let changed = true; changed; ) {
    changed = false;
    const outs = byAbs((t) => free(t) && t.amount < 0n);
    const ins = byAbs((t) => free(t) && t.amount > 0n);
    const candsFor = (t: Tx, pool: Tx[]) =>
      pool.filter((p) => p.accountId !== t.accountId && free(p) && Math.abs(diffDays(p.date, t.date)) <= o.transferWindowDays && plausiblePair(t, p));
    // Força do par pela saída: nome seu (ou igual ao da entrada) vale mais que saída sem nome, que
    // vale mais que saída para outro nome. Desempata dois Pix iguais no mesmo dia quando só um foi
    // para você; a distância em dias continua mandando.
    const strength = (x: Tx, y: Tx) => {
      const [out, inn] = x.amount < 0n ? [x, y] : [y, x];
      const no = counterparty(out.description);
      if (!no) return 1;
      const ni = counterparty(inn.description);
      return isSelf(no) || (ni !== null && shareWord(no, ni)) ? 0 : 2;
    };
    const bestFor = (t: Tx, pool: Tx[]) => pickClosest(candsFor(t, pool), (p) => Math.abs(diffDays(p.date, t.date)) * 3 + strength(t, p));

    for (const [key, outList] of outs) {
      const inList = ins.get(key);
      if (!inList) continue;
      for (const a of outList) {
        if (!free(a)) continue;
        const b = bestFor(a, inList);
        if (!b || b === "ambiguous") continue;
        const back = bestFor(b, outList);
        if (back !== a) continue; // melhor escolha precisa ser mútua
        const types = [typeOf(a), typeOf(b)];
        const kind = types.includes("credit_card") ? "card_payment" : types.includes("investment") ? "investment_move" : "transfer_internal";
        const gid = groupId(a, b);
        for (const t of [a, b]) {
          t.kind = kind;
          t.transferGroupId = gid;
        }
        stats[kind] = (stats[kind] ?? 0) + 2;
        changed = true;
      }
    }
  }
  // O que continua com candidatos empatados vai para revisão, um registro por grupo em conflito.
  {
    const groupOf = new Map<string, Ambiguity>();
    const outs = byAbs((t) => free(t) && t.amount < 0n);
    const ins = byAbs((t) => free(t) && t.amount > 0n);
    for (const [key, outList] of outs) {
      const inList = ins.get(key);
      if (!inList) continue;
      for (const a of outList) {
        const c = inList.filter((p) => p.accountId !== a.accountId && Math.abs(diffDays(p.date, a.date)) <= o.transferWindowDays && plausiblePair(a, p));
        if (c.length === 0) continue;
        const ids = [a.id, ...c.map((p) => p.id)];
        let g = ids.map((i) => groupOf.get(i)).find(Boolean);
        if (!g) {
          g = { type: "transfer", txIds: [], reason: "Mais de um par possível para a mesma transferência" };
          ambiguities.push(g);
        }
        for (const i of ids) {
          if (!g.txIds.includes(i)) g.txIds.push(i);
          groupOf.set(i, g);
        }
      }
    }
  }

  // 3. Investimentos por descrição e rendimentos.
  for (const t of work) {
    if (!free(t)) continue;
    const type = typeOf(t);
    if (type === "investment") {
      if (t.amount > 0n && matches(o.investmentYieldPatterns, t.description)) t.kind = "income";
      else t.kind = "investment_move";
      if (t.kind === "investment_move") stats.investment_move!++;
    } else if (isCash(t) && matches(o.investmentPatterns, t.description)) {
      t.kind = "investment_move";
      stats.investment_move!++;
    }
  }

  // 4. Estornos. Entrada em cartão que não é pagamento, ou entrada com padrão de estorno.
  const refunded = new Map<string, bigint>(); // original -> total já estornado (positivo)
  const refundCandidates = work
    .filter((t) => free(t) && t.amount > 0n && (matches(o.refundPatterns, t.description) || typeOf(t) === "credit_card"))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  for (const r of refundCandidates) {
    const originals = work.filter(
      (t) =>
        t.id !== r.id &&
        !t.removedAt &&
        t.accountId === r.accountId &&
        t.amount < 0n &&
        (t.kind === "unclassified" || t.kind === "expense") &&
        diffDays(t.date, r.date) >= 0 &&
        diffDays(t.date, r.date) <= o.refundWindowDays &&
        abs(t.amount) - (refunded.get(t.id) ?? 0n) >= r.amount,
    );
    const exact = originals.filter((t) => abs(t.amount) === r.amount);
    const similar = originals.filter((t) => shareWord(t.description, r.description));
    const pool = exact.length > 0 ? exact : similar;
    const pick = pickClosest(pool, (t) => diffDays(t.date, r.date));
    r.kind = "refund";
    if (pick && pick !== "ambiguous") {
      r.refundOfId = pick.id;
      r.categoryId = r.categoryId ?? pick.categoryId ?? null;
      refunded.set(pick.id, (refunded.get(pick.id) ?? 0n) + r.amount);
      stats.refund_linked!++;
    } else {
      if (pick === "ambiguous") ambiguities.push({ type: "refund", txIds: [r.id, ...pool.map((t) => t.id)], reason: "Estorno com mais de uma compra original igualmente provável" });
      stats.refund_unlinked!++;
    }
  }

  // 5. Resto.
  for (const t of work) {
    if (free(t)) t.kind = t.amount < 0n ? "expense" : "income";
  }

  return { txs: work, bills: updatedBills, ambiguities, stats };
}
