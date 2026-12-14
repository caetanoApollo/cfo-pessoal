/**
 * Cliente da API da Pluggy e mapeamento para o domínio.
 * Campos conferidos nos tipos do SDK oficial pluggy-sdk 0.98.0 (types/account, transaction,
 * creditCardBills, investment, item). O que os tipos não dizem fica marcado como premissa.
 */
import { abs, centsFromNumber, type Cents } from "../domain/money.js";
import { toLocalDate, type ISODate } from "../domain/dates.js";
import type { Account, AccountType, CardBill, Tx } from "../domain/types.js";
import type { Investment } from "../engines/investments.js";

export const PLUGGY_BASE = "https://api.pluggy.ai";

export interface PluggyPage<T> {
  results: T[];
  page: number;
  total: number;
  totalPages: number;
}

export interface PluggyItem {
  id: string;
  connector: { id: number; name: string; imageUrl?: string } | null;
  status: "UPDATED" | "UPDATING" | "WAITING_USER_INPUT" | "WAITING_USER_ACTION" | "MERGING" | "LOGIN_ERROR" | "OUTDATED";
  executionStatus: string;
  error: { code: string; message: string } | null;
  lastUpdatedAt: string | null;
  /** Fim da autorização do MeuPluggy para esta aplicação (dura um ano). */
  consentExpiresAt?: string | null;
}

export interface PluggyAccount {
  id: string;
  itemId?: string;
  type: "BANK" | "CREDIT";
  subtype?: "SAVINGS_ACCOUNT" | "CHECKING_ACCOUNT" | "CREDIT_CARD";
  name: string;
  marketingName?: string | null;
  number?: string;
  balance: number;
  currencyCode?: string;
  creditData?: {
    balanceCloseDate: string | null;
    balanceDueDate: string | null;
    creditLimit: number | null;
    availableCreditLimit: number | null;
  } | null;
}

export interface PluggyTransaction {
  id: string;
  accountId: string;
  description: string;
  descriptionRaw?: string | null;
  amount: number;
  date: string;
  /** DEBIT: dinheiro saindo da conta. CREDIT: entrando. (definição do SDK) */
  type: "CREDIT" | "DEBIT";
  status?: "PENDING" | "POSTED";
  category?: string | null;
  currencyCode?: string;
  creditCardMetadata?: {
    installmentNumber?: number;
    totalInstallments?: number;
    totalAmount?: number;
    purchaseDate?: string;
    billId?: string;
  } | null;
  merchant?: { name?: string; businessName?: string; cnpj?: string } | null;
}

export interface PluggyBill {
  id: string;
  dueDate: string;
  billClosingDate: string | null;
  totalAmount: number;
  minimumPaymentAmount?: number | null;
  payments?: { id: string; paymentDate: string; amount: number }[];
}

/** Campos conforme docs.pluggy.ai/docs/investments; quase todos opcionais e nulos no Open Finance. */
/** Movimento de uma aplicação. INTEREST = provento: dividendo, JCP, rendimento de FII, cupom. */
export interface PluggyInvestmentTransaction {
  id: string;
  type: string;
  movementType?: string | null;
  date: string;
  amount: number;
  description?: string | null;
}

export interface PluggyInvestment {
  id: string;
  itemId: string;
  type: string;
  subtype: string | null;
  name: string;
  code: string | null;
  isin?: string | null;
  balance: number;
  amount?: number | null;
  amountOriginal?: number | null;
  amountProfit?: number | null;
  amountWithdrawal?: number | null;
  taxes?: number | null;
  taxes2?: number | null;
  value?: number | null;
  quantity?: number | null;
  date?: string | null;
  dueDate?: string | null;
  issueDate?: string | null;
  rate?: number | null;
  rateType?: string | null;
  fixedAnnualRate?: number | null;
  issuer?: string | null;
  lastMonthRate?: number | null;
  lastTwelveMonthsRate?: number | null;
  annualRate?: number | null;
  currencyCode?: string;
  status?: "ACTIVE" | "PENDING" | "TOTAL_WITHDRAWAL" | null;
}

const optCents = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? null : centsFromNumber(v));
const optNum = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? null : v);
const optDate = (v: string | null | undefined) => (v ? pluggyDate(v) : null);

/** Aplicação da Pluggy no formato do app, com a instituição de onde veio. */
export function normalizeInvestment(i: PluggyInvestment, institution: string): Investment {
  const taxes = i.taxes == null && i.taxes2 == null ? null : centsFromNumber((i.taxes ?? 0) + (i.taxes2 ?? 0));
  return {
    id: i.id,
    itemId: i.itemId,
    institution,
    name: i.name.replace(/\s+/g, " ").trim(),
    code: i.code ?? null,
    isin: i.isin ?? null,
    type: i.type,
    subtype: i.subtype ?? null,
    balance: centsFromNumber(i.balance),
    gross: optCents(i.amount),
    invested: optCents(i.amountOriginal),
    profit: optCents(i.amountProfit),
    withdrawable: optCents(i.amountWithdrawal),
    taxes,
    quantity: optNum(i.quantity),
    unitValue: optNum(i.value),
    date: optDate(i.date),
    dueDate: optDate(i.dueDate),
    issueDate: optDate(i.issueDate),
    rate: optNum(i.rate),
    rateType: i.rateType ?? null,
    fixedAnnualRate: optNum(i.fixedAnnualRate),
    issuer: i.issuer ?? null,
    lastMonthRate: optNum(i.lastMonthRate),
    lastTwelveMonthsRate: optNum(i.lastTwelveMonthsRate),
    annualRate: optNum(i.annualRate),
    status: i.status ?? null,
  };
}

export class PluggyError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface PluggyClientOptions {
  baseUrl?: string;
  fetch?: Fetch;
  /** Espera entre tentativas, em ms; injetável para os testes não dormirem. */
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
}

export class PluggyClient {
  private apiKey: string | null = null;
  private readonly baseUrl: string;
  private readonly fetchImpl: Fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxRetries: number;

  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    opts: PluggyClientOptions = {},
  ) {
    this.baseUrl = opts.baseUrl ?? PLUGGY_BASE;
    this.fetchImpl = opts.fetch ?? ((i, init) => fetch(i, init));
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.maxRetries = opts.maxRetries ?? 4;
  }

  private async auth(force = false): Promise<string> {
    if (this.apiKey && !force) return this.apiKey;
    const res = await this.fetchImpl(`${this.baseUrl}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: this.clientId, clientSecret: this.clientSecret, nonExpiring: false }),
    });
    if (!res.ok) throw new PluggyError(`Autenticação na Pluggy falhou (HTTP ${res.status}). Confira PLUGGY_CLIENT_ID e PLUGGY_CLIENT_SECRET.`, res.status);
    const body = (await res.json()) as { apiKey?: string };
    if (!body.apiKey) throw new PluggyError("Resposta de /auth sem apiKey", res.status);
    this.apiKey = body.apiKey;
    return this.apiKey;
  }

  /** Chamada autenticada com nova autenticação em 401 e novas tentativas com espera crescente em 429 e 5xx. */
  private async send<T>(method: "GET" | "POST" | "PATCH", path: string, query: Record<string, string | number | undefined>, body?: unknown): Promise<T> {
    const url = new URL(`${this.baseUrl}/${path.replace(/^\//, "")}`);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
    return this.request<T>(method, url, body);
  }

  private async request<T>(method: "GET" | "POST" | "PATCH", url: URL, body?: unknown): Promise<T> {
    let reauthed = false;
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { "X-API-KEY": await this.auth() };
      if (body !== undefined) headers["content-type"] = "application/json";
      const res = await this.fetchImpl(url.toString(), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      if (res.ok) return (await res.json()) as T;
      if (res.status === 401 && !reauthed) {
        reauthed = true;
        await this.auth(true);
        continue;
      }
      // 429 num PATCH é o limite de 1 atualização por hora: esperar segundos não adianta.
      if (((res.status === 429 && method !== "PATCH") || res.status >= 500) && attempt < this.maxRetries) {
        await this.sleep(500 * 2 ** attempt);
        continue;
      }
      throw new PluggyError(`${method} ${url.pathname} falhou com HTTP ${res.status}`, res.status);
    }
  }

  get<T>(path: string, query: Record<string, string | number | undefined> = {}): Promise<T> {
    return this.send<T>("GET", path, query);
  }

  /**
   * Connect Token para abrir o Pluggy Connect no navegador. Vale 30 minutos e só alcança os itens
   * criados com ele. As opções vão dentro de "options": na raiz a API ignora sem erro.
   */
  async createConnectToken(options: { clientUserId?: string; webhookUrl?: string } = {}, itemId?: string): Promise<string> {
    const r = await this.send<{ accessToken?: string }>("POST", "connect_token", {}, { ...(itemId ? { itemId } : {}), options });
    if (!r.accessToken) throw new PluggyError("Resposta de /connect_token sem accessToken", 200);
    return r.accessToken;
  }

  /** Lê todas as páginas (máximo da API: 500 por página). Falha inteira se uma página falhar. */
  async getAll<T>(path: string, query: Record<string, string | number | undefined> = {}): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; ; page++) {
      const r = await this.get<PluggyPage<T>>(path, { ...query, pageSize: 500, page });
      all.push(...r.results);
      if (page >= (r.totalPages || 1)) return all;
    }
  }

  item(itemId: string) {
    return this.get<PluggyItem>(`items/${encodeURIComponent(itemId)}`);
  }
  /**
   * Pede à Pluggy para ler o banco de novo agora (PATCH /items/{id}). A leitura termina depois, de
   * forma assíncrona; o item fica UPDATING até lá. Para client IDs novos o limite é 1 por hora.
   */
  updateItem(itemId: string) {
    return this.send<PluggyItem>("PATCH", `items/${encodeURIComponent(itemId)}`, {}, {});
  }
  async accounts(itemId: string) {
    return (await this.get<PluggyPage<PluggyAccount>>("accounts", { itemId })).results;
  }
  /**
   * GET /v2/transactions, paginado por cursor: cada resposta traz "next" (a query da próxima
   * página) ou null. O /transactions antigo responde 410 para aplicações criadas depois de
   * 2026-06-02 e sai do ar para todas em 2026-12-31. Os filtros de data são dateFrom e dateTo.
   */
  async transactions(accountId: string, from: ISODate, to: ISODate): Promise<PluggyTransaction[]> {
    const base = new URL(`${this.baseUrl}/v2/transactions`);
    let url: URL | null = new URL(`?${new URLSearchParams({ accountId, dateFrom: from, dateTo: to })}`, base);
    const all: PluggyTransaction[] = [];
    const seen = new Set<string>();
    while (url) {
      if (url.origin !== base.origin || url.pathname !== base.pathname) throw new PluggyError(`Cursor de /v2/transactions aponta para fora da API: ${url.origin}${url.pathname}`, 0);
      if (seen.has(url.search)) throw new PluggyError("Cursor de /v2/transactions repetido", 0);
      seen.add(url.search);
      const r: { results: PluggyTransaction[]; next: string | null } = await this.request("GET", url);
      all.push(...r.results);
      url = r.next ? new URL(r.next, base) : null;
    }
    return all;
  }
  bills(accountId: string) {
    return this.getAll<PluggyBill>("bills", { accountId });
  }
  investments(itemId: string) {
    return this.getAll<PluggyInvestment>("investments", { itemId });
  }
  investmentTransactions(investmentId: string) {
    return this.getAll<PluggyInvestmentTransaction>(`investments/${encodeURIComponent(investmentId)}/transactions`);
  }
  loans(itemId: string) {
    return this.getAll<Record<string, unknown>>("loans", { itemId });
  }
}

/**
 * Data de calendário de um campo de data da Pluggy. Os tipos do SDK não dizem se "date" é um
 * instante real ou uma data pura gravada à meia-noite UTC; as duas leituras pedem tratamentos
 * opostos. Meia-noite UTC exata é tratada como data pura; qualquer outro horário é convertido para
 * o dia em São Paulo (o que também cobre meia-noite de Brasília, 03:00Z).
 */
export function pluggyDate(value: string): ISODate {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  if (/T00:00:00(\.0+)?Z$/.test(value)) return value.slice(0, 10);
  return toLocalDate(value);
}

export function mapAccountType(a: Pick<PluggyAccount, "type" | "subtype">): AccountType {
  if (a.subtype === "CREDIT_CARD" || a.type === "CREDIT") return "credit_card";
  if (a.subtype === "SAVINGS_ACCOUNT") return "savings";
  return "checking";
}

export function normalizeAccount(a: PluggyAccount): Account {
  return { id: a.id, type: mapAccountType(a), name: a.marketingName || a.name };
}

/**
 * Saldo na convenção do ledger (negativo reduz o valor). Para cartão, assume-se que o saldo da
 * Pluggy é a dívida em valor positivo; o relatório de sincronização compara com as faturas para
 * confirmar essa premissa com dado real.
 */
export function normalizeBalance(a: PluggyAccount): Cents {
  const v = centsFromNumber(a.balance);
  return mapAccountType(a) === "credit_card" ? -abs(v) : v;
}

/**
 * O sinal vem do campo type (definido pelo SDK: DEBIT sai, CREDIT entra) e o valor, do módulo de
 * amount. Assim não importa se a API manda compra de cartão positiva ou negativa.
 * A data é a data local de São Paulo do instante informado.
 */
export function normalizeTransaction(t: PluggyTransaction, accountId: string = t.accountId): Tx {
  const magnitude = abs(centsFromNumber(t.amount));
  const cc = t.creditCardMetadata ?? null;
  return {
    id: `px:${t.id}`,
    accountId,
    externalId: t.id,
    date: pluggyDate(t.date),
    amount: t.type === "DEBIT" ? -magnitude : magnitude,
    description: t.description,
    kind: "unclassified",
    billId: cc?.billId ? `px:${cc.billId}` : null,
    installmentNumber: cc?.installmentNumber ?? null,
    installmentTotal: cc?.totalInstallments ?? null,
    removedAt: null,
  };
}

/** Fatura: paga quando a soma dos pagamentos cobre o total; senão guarda o que falta. */
export function normalizeBill(b: PluggyBill, accountId: string): CardBill {
  const total = abs(centsFromNumber(b.totalAmount));
  const payments = b.payments ?? [];
  const paid = payments.reduce((s, p) => s + abs(centsFromNumber(p.amount)), 0n);
  const lastPayment = payments.map((p) => pluggyDate(p.paymentDate)).sort().at(-1) ?? null;
  return {
    id: `px:${b.id}`,
    accountId,
    closingDate: b.billClosingDate ? pluggyDate(b.billClosingDate) : null,
    dueDate: pluggyDate(b.dueDate),
    total,
    paidAt: paid >= total && total > 0n ? lastPayment : null,
    outstanding: paid > 0n && paid < total ? total - paid : null,
  };
}
