import { describe, expect, it } from "vitest";
import { createLoginLimiter, hashPassword, issueSession, loadAuthConfig, readCookie, validSession, verifyPassword } from "../src/server/auth.js";
import { chatStream, cleanMessages, financialContext, loadAiConfig } from "../src/server/assistant.js";
import { runTool } from "../src/server/aiTools.js";
import { buildDashboard } from "../src/demo/pipeline.js";
import { buildDemoData } from "../src/demo/dataset.js";

describe("login", () => {
  const hash = hashPassword("uma frase longa de teste");
  const cfg = loadAuthConfig({ CFO_PASSWORD_HASH: hash, CFO_SESSION_SECRET: "a".repeat(64) })!;

  it("confere a senha pelo hash e recusa a errada", () => {
    expect(hash.startsWith("scrypt:")).toBe(true);
    expect(hash).not.toContain("$");
    expect(verifyPassword("uma frase longa de teste", hash)).toBe(true);
    expect(verifyPassword("outra", hash)).toBe(false);
  });

  it("sessão assinada, com validade, e não aceita adulteração nem outro segredo", () => {
    const s = issueSession(cfg, 1_000);
    expect(validSession(cfg, s.value, 2_000)).toBe(true);
    expect(validSession(cfg, s.value, 1_000 + s.maxAge * 1000 + 1)).toBe(false);
    expect(validSession(cfg, s.value.replace(/^\d/, "9"), 2_000)).toBe(false);
    const other = loadAuthConfig({ CFO_PASSWORD_HASH: hash, CFO_SESSION_SECRET: "b".repeat(64) })!;
    expect(validSession(other, s.value, 2_000)).toBe(false);
    expect(readCookie(`x=1; cfo_session=${encodeURIComponent(s.value)}`, "cfo_session")).toBe(s.value);
  });

  it("exige segredo de sessão longo e bloqueia depois de 5 erros", () => {
    expect(() => loadAuthConfig({ CFO_PASSWORD_HASH: hash, CFO_SESSION_SECRET: "curto" })).toThrow(/32/);
    expect(loadAuthConfig({})).toBeNull();
    const lim = createLoginLimiter(5, 1000);
    for (let i = 0; i < 5; i++) lim.fail("ip", 100);
    expect(lim.blocked("ip", 200)).toBe(true);
    expect(lim.blocked("ip", 1200)).toBe(false);
  });
});

describe("assistente", () => {
  it("sem modelo nem chave fica desligado; provedor vem da URL", () => {
    expect(loadAiConfig({})).toBeNull();
    expect(loadAiConfig({ AI_MODEL: "m", AI_BASE_URL: "https://api.groq.com/openai/v1" })?.provider).toBe("Groq");
    expect(loadAiConfig({ AI_MODEL: "m", AI_BASE_URL: "http://ollama:11434/v1/" })).toMatchObject({ provider: "Ollama", baseUrl: "http://ollama:11434/v1" });
  });

  it("valida a conversa", () => {
    expect(cleanMessages([])).toBeNull();
    expect(cleanMessages([{ role: "system", content: "x" }])).toBeNull();
    expect(cleanMessages([{ role: "user", content: "oi" }, { role: "assistant", content: "olá" }])).toBeNull();
    expect(cleanMessages([{ role: "user", content: "oi" }])).toEqual([{ role: "user", content: "oi" }]);
  });

  it("contexto tem números agregados e diz quando faltam taxas", () => {
    const text = financialContext(buildDashboard(buildDemoData()), null);
    expect(text).toContain("Patrimônio líquido");
    expect(text).toContain("indisponíveis");
    expect(text).not.toMatch(/\d{3}\.\d{3}\.\d{3}-\d{2}/);
  });

  it("lê o stream no formato da OpenAI e explica erro do provedor", async () => {
    const cfg = loadAiConfig({ AI_MODEL: "m", AI_API_KEY: "k" })!;
    const sse = 'data: {"choices":[{"delta":{"content":"Olá"}}]}\n\ndata: {"choices":[{"delta":{"content":", tudo"}}]}\n\ndata: [DONE]\n\n';
    let sent: { headers: Record<string, string>; body: string } | null = null;
    const ok = async (_u: string, init?: RequestInit) => {
      sent = { headers: init!.headers as Record<string, string>, body: String(init!.body) };
      return new Response(sse, { status: 200 });
    };
    let out = "";
    for await (const e of chatStream(cfg, "ctx", [{ role: "user", content: "oi" }], ok)) if (e.t === "text") out += e.v;
    expect(out).toBe("Olá, tudo");
    expect(sent!.headers.authorization).toBe("Bearer k");
    expect(JSON.parse(sent!.body).messages[0].content).toContain("ctx");
    const limited = async () => new Response(JSON.stringify({ error: { message: "rate" } }), { status: 429 });
    await expect(chatStream(cfg, "c", [{ role: "user", content: "oi" }], limited).next()).rejects.toThrow(/limite de uso/);
    const broke = async () => new Response(JSON.stringify({ error: "Add usage credits or subscribe to continue" }), { status: 403 });
    await expect(chatStream(cfg, "c", [{ role: "user", content: "oi" }], broke).next()).rejects.toThrow(/sem créditos/);
  });

  it("usa Ollama Cloud por padrão quando só a chave existe", () => {
    expect(loadAiConfig({})).toBeNull();
    const c = loadAiConfig({ AI_API_KEY: "k" })!;
    expect(c.baseUrl).toBe("https://ollama.com/v1");
    expect(c.model).toBe("gpt-oss:120b");
    expect(c.provider).toBe("Ollama Cloud");
    expect(loadAiConfig({ AI_BASE_URL: "http://ollama:11434/v1", AI_MODEL: "qwen3:8b" })!.provider).toBe("Ollama");
  });

  it("executa as ferramentas pedidas pelo modelo e devolve o resultado na rodada seguinte", async () => {
    const cfg = loadAiConfig({ AI_MODEL: "m", AI_API_KEY: "k" })!;
    const sse = (...chunks: unknown[]) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
    const bodies: { messages: { role: string; content: string | null; tool_call_id?: string }[]; tools?: unknown[] }[] = [];
    const fake = async (_u: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init!.body)));
      if (bodies.length === 1)
        // Argumentos chegam em dois pedaços, como no stream da OpenAI.
        return new Response(
          sse(
            { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "somar", arguments: '{"a":' } }] } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "2}" } }] } }] },
          ),
        );
      return new Response(sse({ choices: [{ delta: { content: "Deu 4." } }] }));
    };
    const runs: unknown[] = [];
    const tools = { specs: [{ type: "function" as const, function: { name: "somar", description: "", parameters: {} } }], run: (_n: string, a: unknown) => (runs.push(a), '{"r":4}'), label: () => "Somando" };
    const events = [];
    for await (const e of chatStream(cfg, "ctx", [{ role: "user", content: "2+2?" }], fake, undefined, tools)) events.push(e);
    expect(runs).toEqual([{ a: 2 }]);
    expect(events).toEqual([{ t: "status", v: "Somando" }, { t: "text", v: "Deu 4." }]);
    expect(bodies[0]!.tools).toHaveLength(1);
    const tool = bodies[1]!.messages.find((m) => m.role === "tool")!;
    expect(tool).toMatchObject({ tool_call_id: "c1", content: '{"r":4}' });
  });

  it("segue sem ferramentas quando o modelo não as aceita", async () => {
    const cfg = loadAiConfig({ AI_MODEL: "m" })!;
    let n = 0;
    const fake = async (_u: string, init?: RequestInit) => {
      n++;
      if (JSON.parse(String(init!.body)).tools) return new Response(JSON.stringify({ error: "model does not support tools" }), { status: 400 });
      return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
    };
    const tools = { specs: [{ type: "function" as const, function: { name: "x", description: "", parameters: {} } }], run: () => "{}" };
    const out = [];
    for await (const e of chatStream(cfg, "c", [{ role: "user", content: "oi" }], fake, undefined, tools)) out.push(e);
    expect(out).toEqual([{ t: "text", v: "ok" }]);
    expect(n).toBe(2);
  });
});

describe("ferramentas do assistente", () => {
  const d = buildDashboard(buildDemoData());
  const today = d.data.today;
  const from = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;

  it("busca transações com nome tratado, sem descrição bruta nem ids", () => {
    const r = JSON.parse(runTool(d, "buscar_transacoes", { de: from, ate: today, tipo: "gasto", limite: 5, ordem: "valor" }));
    expect(r.encontradas).toBeGreaterThan(0);
    expect(r.transacoes.length).toBeLessThanOrEqual(5);
    const t = r.transacoes[0];
    expect(Object.keys(t)).toEqual(expect.arrayContaining(["data", "nome", "valor_reais", "categoria", "conta"]));
    expect(t).not.toHaveProperty("id");
    expect(t).not.toHaveProperty("description");
    const vals = r.transacoes.map((x: { valor_reais: number }) => Math.abs(x.valor_reais));
    expect(vals).toEqual([...vals].sort((a: number, b: number) => b - a));
  });

  it("soma por categoria bate com o total e respeita o período", () => {
    const r = JSON.parse(runTool(d, "resumo_por", { agrupar: "categoria", de: from, ate: today, limite: 60 }));
    const sum = r.grupos.reduce((s: number, g: { total_reais: number }) => s + g.total_reais, 0);
    expect(Math.round(sum * 100)).toBe(Math.round(r.total_reais * 100));
    const meses = JSON.parse(runTool(d, "resumo_por", { agrupar: "mes", de: from, ate: today }));
    for (const g of meses.grupos) expect(g.grupo >= from.slice(0, 7) && g.grupo <= today.slice(0, 7)).toBe(true);
  });

  it("recusa datas inválidas e ferramenta desconhecida sem lançar erro", () => {
    expect(JSON.parse(runTool(d, "buscar_transacoes", { de: "ontem", ate: today })).erro).toBeTruthy();
    expect(JSON.parse(runTool(d, "resumo_por", { agrupar: "mes", de: today, ate: from })).erro).toBeTruthy();
    expect(JSON.parse(runTool(d, "rm -rf", {})).erro).toMatch(/desconhecida/);
  });

  it("série mensal, carteira e assinaturas respondem JSON", () => {
    expect(JSON.parse(runTool(d, "serie_mensal", { meses: 3 }))).toHaveLength(Math.min(3, d.months.length));
    expect(JSON.parse(runTool(d, "carteira", {}))).toBeTruthy();
    expect(Array.isArray(JSON.parse(runTool(d, "assinaturas", {})))).toBe(true);
  });
});
