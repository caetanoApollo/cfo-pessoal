/**
 * Assistente de finanças e investimentos. Fala com qualquer API compatível com a da OpenAI
 * (/chat/completions). Padrão: Ollama Cloud (ollama.com/v1); também serve um Ollama na própria VM,
 * Groq ou OpenRouter. Quem escolhe é o .env.
 *
 * O que sai do servidor: um resumo com números agregados, a conversa e o resultado das consultas
 * que o modelo pedir (lançamentos com data, nome tratado, valor e categoria; ver aiTools.ts).
 * Não sai CPF, número de conta, id da Pluggy nem a descrição bruta do extrato.
 */
import type { Dashboard } from "../demo/pipeline.js";
import { formatBRL, type Cents } from "../domain/money.js";
import { categoriesForMonth, previousMonth, spendEntries } from "../engines/analysis.js";
import { portfolio, portfolioText } from "../engines/investments.js";
import { goalPlan } from "../engines/plans.js";
import { categoryLabel } from "../ledger/categories.js";
import { monthOf } from "../domain/dates.js";
import type { ToolSpec } from "./aiTools.js";

export interface AiConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Nome do provedor para a tela ("Groq", "OpenRouter"...), derivado da URL. */
  provider: string;
}

/** Sem AI_MODEL não há assistente: o modelo muda de nome com frequência e precisa vir do .env. */
export function loadAiConfig(env: NodeJS.ProcessEnv = process.env): AiConfig | null {
  const apiKey = env.AI_API_KEY?.trim() ?? "";
  const baseUrl = (env.AI_BASE_URL?.trim() || "https://ollama.com/v1").replace(/\/+$/, "");
  // Sem modelo e sem chave, o assistente fica desligado. Com só a chave, vale o padrão do Ollama Cloud.
  const model = env.AI_MODEL?.trim() || (apiKey && /ollama\.com/.test(baseUrl) ? "gpt-oss:120b" : "");
  if (!model) return null;
  const host = (() => {
    try {
      return new URL(baseUrl).hostname;
    } catch {
      return baseUrl;
    }
  })();
  const provider = /groq/.test(host)
    ? "Groq"
    : /openrouter/.test(host)
      ? "OpenRouter"
      : /googleapis|generativelanguage/.test(host)
        ? "Gemini"
        : /(^|\.)ollama\.com$/.test(host)
          ? "Ollama Cloud"
          : /localhost|127\.0\.0\.1|ollama/.test(host)
            ? "Ollama"
          : host;
  return { baseUrl, apiKey, model, provider };
}

export interface Rates {
  /** Taxas anuais em %, da BrasilAPI (Banco Central). */
  selic: number | null;
  cdi: number | null;
  ipca: number | null;
  fetchedAt: string;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Selic, CDI e IPCA atuais. Sem elas o modelo compararia com taxas da memória dele, que envelhecem. */
export function createRatesCache(fetchImpl: Fetch = fetch, ttlMs = 6 * 3_600_000) {
  let cached: Rates | null = null;
  return async (): Promise<Rates | null> => {
    if (cached && Date.now() - new Date(cached.fetchedAt).getTime() < ttlMs) return cached;
    try {
      const res = await fetchImpl("https://brasilapi.com.br/api/taxas/v1", { signal: AbortSignal.timeout(6000) });
      if (!res.ok) return cached;
      const list = (await res.json()) as { nome: string; valor: number }[];
      const pick = (n: string) => list.find((x) => x.nome.toLowerCase() === n)?.valor ?? null;
      cached = { selic: pick("selic"), cdi: pick("cdi"), ipca: pick("ipca"), fetchedAt: new Date().toISOString() };
      return cached;
    } catch {
      return cached;
    }
  };
}

const fmt = (c: Cents) => formatBRL(c);

/** Resumo da situação financeira em texto, montado pelo próprio app a partir do banco local. */
export function financialContext(d: Dashboard, rates: Rates | null): string {
  const today = d.data.today;
  const lines: string[] = [`Data de hoje: ${today}. Valores em reais.`];
  if (rates && (rates.selic !== null || rates.cdi !== null || rates.ipca !== null))
    lines.push(
      `Taxas atuais (BrasilAPI/Banco Central, lidas em ${rates.fetchedAt.slice(0, 10)}): ${[
        rates.selic !== null ? `Selic ${rates.selic}% a.a.` : null,
        rates.cdi !== null ? `CDI ${rates.cdi}% a.a.` : null,
        rates.ipca !== null ? `IPCA ${rates.ipca}% em 12 meses` : null,
      ]
        .filter(Boolean)
        .join(", ")}.`,
    );
  else lines.push("Taxas atuais (Selic, CDI, IPCA): indisponíveis agora. Não suponha valores; diga que não sabe.");

  const cash = d.data.accounts.filter((a) => a.type === "checking" || a.type === "savings").reduce((s, a) => s + (d.balances[a.id] ?? 0n), 0n);
  lines.push(
    "",
    "## Patrimônio",
    `Patrimônio líquido: ${fmt(d.worth.net)}. Conta corrente e poupança: ${fmt(cash)}. Dívida de cartão: ${fmt(d.worth.liabilities)}.`,
    `Reserva mínima definida pelo usuário: ${fmt(d.data.reserve)}. Livre para gastar nos próximos 30 dias sem furar a reserva: ${fmt(d.livre.free)}.`,
  );

  const full = d.months.slice(0, -1).slice(-6);
  if (full.length) {
    lines.push("", "## Últimos meses completos (receita, gasto, sobra, taxa de poupança)");
    for (const m of full)
      lines.push(`- ${m.month}: entrou ${fmt(m.income)}, gastou ${fmt(m.spent)}, sobrou ${fmt(m.net)}${m.savingsRate !== null ? ` (${(m.savingsRate * 100).toFixed(1)}%)` : ""}`);
  }

  const entries = spendEntries(d.txs, (t) => t.description, { splits: d.data.splits });
  const last = previousMonth(monthOf(today));
  const cats = categoriesForMonth(entries, last, 3)
    .filter((c) => c.total > 0n)
    .slice(0, 8);
  if (cats.length) {
    lines.push("", `## Gasto por categoria em ${last} (média dos 3 meses anteriores entre parênteses)`);
    for (const c of cats) lines.push(`- ${categoryLabel(c.category)}: ${fmt(c.total)} (${fmt(c.baseline)})`);
  }

  const subs = d.subscriptions.filter((s) => s.active);
  if (subs.length) lines.push("", `Assinaturas e cobranças recorrentes ativas: ${subs.length}, somando ${fmt(subs.reduce((s, x) => s + x.monthly, 0n))} por mês.`);

  const goals = (d.data.goals ?? []).map((g) => goalPlan(g, today));
  if (goals.length) {
    lines.push("", "## Metas");
    for (const g of goals) lines.push(`- ${g.name}: ${fmt(g.saved)} de ${fmt(g.target)} até ${g.due}; ${g.done ? "atingida" : `${fmt(g.monthly)} por mês`}`);
  }

  const p = portfolio(d.data.investments ?? [], today);
  lines.push("", "## Investimentos");
  if (p.count) lines.push(portfolioText(p, fmt));
  else {
    const inv = d.data.accounts.filter((a) => a.type === "investment").reduce((s, a) => s + (d.balances[a.id] ?? 0n), 0n);
    lines.push(inv > 0n ? `Total em investimentos: ${fmt(inv)}. O detalhe de cada aplicação ainda não foi lido.` : "Nenhuma aplicação encontrada.");
  }
  return lines.join("\n");
}

export const SYSTEM_PROMPT = `Você é o analista financeiro pessoal do app CFO pessoal. Responde em português do Brasil, direto, sem enrolação.

# Como trabalhar
- O bloco "Dados do usuário" traz o resumo. Para qualquer pergunta que dependa de lançamentos, períodos, lugares ou categorias, CHAME AS FERRAMENTAS em vez de supor. Você pode chamar várias, em sequência.
- As ferramentas já devolvem somas exatas. Não refaça somas longas de cabeça; use os totais que vierem. Contas simples (diferença, percentual, média) você pode fazer, mostrando a conta.
- Datas: hoje está no bloco de dados. "Mês passado" é o mês anterior inteiro; o mês atual ainda está em andamento e não deve ser comparado como se estivesse completo.
- Se a ferramenta não trouxer o dado, diga o que falta. Nunca invente valores, cotações, taxas ou datas.
- Você não tem internet. Preço de ação, cota de fundo ou notícia fora dos dados: diga que não sabe o valor atual.

# Como analisar
- Comece pela resposta (número ou conclusão), depois o porquê.
- Compare sempre com uma referência: média dos meses anteriores, mesmo período do ano anterior, renda do mês ou meta.
- Aponte concentração (poucos lugares ou categorias respondendo pela maior parte), tendência (3 meses ou mais na mesma direção) e pontos fora da curva (lançamento muito acima do normal).
- Separe com clareza o que é fato (vem dos dados), o que é cálculo seu e o que é opinião.
- Termine, quando fizer sentido, com uma ou duas ações práticas e o efeito estimado em reais.

# Investimentos
- Ao comparar rentabilidade, use as taxas atuais do bloco de dados. Mostre a conta.
- Renda fixa: IR regressivo (22,5% até 180 dias, 20% até 360, 17,5% até 720, 15% acima); LCI, LCA, CRI e CRA isentos para pessoa física. Diga que a regra pode ter mudado.
- FGC: cite quando relevante, avisando para conferir limites no site do FGC.
- Você não é consultor registrado na CVM. Em "devo comprar/vender X", apresente prós, contras e riscos e deixe a decisão com o usuário.

# Formato
- Respostas curtas por padrão. Tabelas em Markdown para comparações de 3 itens ou mais. Valores como R$ 1.234,56. Não use travessões.

# Exemplos do jeito de responder

Pergunta: Quanto gastei com delivery mês passado?
(chama resumo_por com agrupar=lugar, categoria de alimentação, período do mês passado; depois serie_mensal se precisar de referência)
Resposta: R$ 612,40 em 14 pedidos. É 38% acima da sua média dos 3 meses anteriores (R$ 443,00). Dois lugares somam 70% do total: X (R$ 280,10) e Y (R$ 148,90). Fato: valores do extrato. Opinião: limitar a 2 pedidos por semana deixaria o gasto perto de R$ 350.

Pergunta: Meu gasto está subindo?
(chama serie_mensal com meses=6)
Resposta: Sim, há 3 meses seguidos de alta: | mês | gasto | ... |. A sobra caiu de 22% para 9% da renda. Para entender de onde vem, a próxima consulta seria o resumo por categoria dos dois últimos meses.`;

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

/** Valida a conversa vinda da tela: só papéis conhecidos, texto curto, número limitado de mensagens. */
export function cleanMessages(raw: unknown): ChatMessage[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 40) return null;
  const out: ChatMessage[] = [];
  for (const m of raw) {
    if (!m || (m.role !== "user" && m.role !== "assistant") || typeof m.content !== "string") return null;
    const content = m.content.slice(0, 6000);
    if (!content.trim()) continue;
    out.push({ role: m.role, content });
  }
  if (!out.length || out.at(-1)!.role !== "user") return null;
  // Contexto curto: as 16 últimas mensagens bastam e mantêm o custo por pergunta baixo.
  return out.slice(-16);
}

/** Evento para a tela: texto da resposta ou o que o assistente está consultando. */
export type ChatEvent = { t: "text"; v: string } | { t: "status"; v: string };

export interface ToolRunner {
  specs: ToolSpec[];
  run: (name: string, args: unknown) => string | Promise<string>;
  /** Rótulo curto para a tela ("Consultando transações"). */
  label?: (name: string) => string;
}

interface WireToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}
type WireMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: WireToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

const MAX_ROUNDS = 6;

function providerError(cfg: AiConfig, status: number, body: string): Error {
  const detail = (() => {
    try {
      const j = JSON.parse(body) as { error?: { message?: string } | string };
      return typeof j.error === "string" ? j.error : (j.error?.message ?? "");
    } catch {
      return body.slice(0, 200);
    }
  })();
  const why = /credit|subscri|billing|payment|quota|insufficient/i.test(detail)
    ? "a conta está sem créditos ou sem plano; adicione créditos ou assine no site do provedor"
    : status === 401 || status === 403
      ? "a chave do provedor foi recusada (confira AI_API_KEY)"
      : status === 429
        ? "o limite de uso foi atingido; tente de novo em alguns minutos"
        : status === 404
          ? `o modelo ${cfg.model} não foi encontrado (confira AI_MODEL)`
          : `o provedor respondeu HTTP ${status}`;
  return Object.assign(new Error(`${cfg.provider}: ${why}.${detail ? ` Detalhe: ${detail}` : ""}`), { status: 502, detail });
}

/**
 * Uma rodada em modo stream: repassa o texto conforme chega e junta as chamadas de ferramenta, que
 * chegam em pedaços (id e nome no primeiro, argumentos espalhados nos seguintes).
 */
async function* streamRound(
  cfg: AiConfig,
  messages: WireMessage[],
  tools: ToolSpec[] | undefined,
  fetchImpl: Fetch,
  signal: AbortSignal | undefined,
  calls: WireToolCall[],
): AsyncGenerator<string> {
  const res = await fetchImpl(`${cfg.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
    body: JSON.stringify({ model: cfg.model, stream: true, temperature: 0.2, max_tokens: 2000, messages, ...(tools?.length ? { tools, tool_choice: "auto" } : {}) }),
    signal,
  });
  if (!res.ok || !res.body) throw providerError(cfg, res.status, await res.text().catch(() => ""));
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  type Delta = {
    content?: string | null;
    tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string | Record<string, unknown> } }[];
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      let j: { choices?: { delta?: Delta }[] };
      try {
        j = JSON.parse(data);
      } catch {
        continue; // comentário do provedor
      }
      const delta = j.choices?.[0]?.delta;
      if (!delta) continue;
      if (delta.content) yield delta.content;
      for (const tc of delta.tool_calls ?? []) {
        const i = tc.index ?? calls.length;
        const c = (calls[i] ??= { id: tc.id ?? `call_${i}`, type: "function", function: { name: "", arguments: "" } });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.function.name += tc.function.name;
        const a = tc.function?.arguments;
        if (a) c.function.arguments += typeof a === "string" ? a : JSON.stringify(a);
      }
    }
  }
}

/**
 * Conversa com ferramentas: o modelo pode pedir consultas (transações, somas, carteira), o servidor
 * executa no banco local e devolve o resultado, até o modelo responder em texto. Sem ferramentas
 * (ou com modelo que não as aceita), vira uma conversa simples com o resumo.
 */
export async function* chatStream(
  cfg: AiConfig,
  context: string,
  messages: ChatMessage[],
  fetchImpl: Fetch = fetch,
  signal?: AbortSignal,
  tools?: ToolRunner,
): AsyncGenerator<ChatEvent> {
  const convo: WireMessage[] = [{ role: "system", content: `${SYSTEM_PROMPT}\n\n# Dados do usuário\n${context}` }, ...messages];
  let specs = tools?.specs;
  for (let round = 0; round <= MAX_ROUNDS; round++) {
    // Na última rodada, sem ferramentas: obriga a responder com o que já tem.
    const offer = round < MAX_ROUNDS ? specs : undefined;
    const calls: WireToolCall[] = [];
    let text = "";
    try {
      for await (const piece of streamRound(cfg, convo, offer, fetchImpl, signal, calls)) {
        text += piece;
        yield { t: "text", v: piece };
      }
    } catch (e) {
      // Modelo sem suporte a ferramentas: segue sem elas.
      const detail = String((e as { detail?: string }).detail ?? "");
      if (offer && round === 0 && !text && /tool/i.test(detail)) {
        specs = undefined;
        round--;
        continue;
      }
      throw e;
    }
    const valid = calls.filter((c) => c && c.function.name);
    if (!valid.length || !tools) return;
    convo.push({ role: "assistant", content: text || null, tool_calls: valid });
    for (const c of valid) {
      yield { t: "status", v: tools.label?.(c.function.name) ?? c.function.name };
      let args: unknown = {};
      try {
        args = c.function.arguments ? JSON.parse(c.function.arguments) : {};
      } catch {
        args = {};
      }
      let result: string;
      try {
        result = await tools.run(c.function.name, args);
      } catch (e) {
        result = JSON.stringify({ erro: (e as Error).message });
      }
      convo.push({ role: "tool", tool_call_id: c.id, content: result.slice(0, 24_000) });
    }
    if (text) yield { t: "text", v: "\n\n" };
  }
}

/** Limite simples por janela: protege a cota gratuita de cliques repetidos. */
export function createRateLimit(max: number, windowMs: number) {
  const hits: number[] = [];
  return () => {
    const now = Date.now();
    while (hits.length && now - hits[0]! > windowMs) hits.shift();
    if (hits.length >= max) return false;
    hits.push(now);
    return true;
  };
}
