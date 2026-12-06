/**
 * Servidor local: a PWA, os dados do banco sincronizado, o Connect Token do Pluggy Connect e,
 * se configurado, o receptor de webhooks numa porta separada.
 *
 * O app escuta só em 127.0.0.1; para acessar do celular, use Tailscale, nunca abra a porta para a
 * internet. O webhook é diferente: a Pluggy só entrega em URL pública HTTPS, então ele fica numa
 * porta própria (WEBHOOK_PORT) que só responde POST /webhooks/pluggy, e é essa porta, e só ela,
 * que vai atrás de um túnel HTTPS.
 *
 * Uso: npm run build && npm run start
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { loadConfig } from "../src/config.js";
import { openDb } from "../src/db/db.js";
import { loadLedgerData } from "../src/data/load.js";
import { toWire } from "../src/data/wire.js";
import { PluggyClient } from "../src/ingest/pluggy.js";
import { runSync } from "../src/ingest/job.js";
import { resolveCnpjNames } from "../src/ingest/cnpj.js";
import { pushSubject, sendPushes } from "../src/notify/send.js";
import { addItemId, isItemId, knownItemIds, removeItemId } from "../src/ingest/items.js";
import { recordSyncRun } from "../src/db/repo.js";
import { MUTATION_REASON, mutationFor } from "../src/server/mutations.js";
import { allowedHosts, isTrustedAppRequest } from "../src/server/guard.js";
import { createSyncScheduler, createWebhookHandler } from "../src/server/webhook.js";
import { createEventHub } from "../src/server/events.js";
import { buildDashboard } from "../src/demo/pipeline.js";
import { chatStream, cleanMessages, createRateLimit, createRatesCache, financialContext, loadAiConfig } from "../src/server/assistant.js";
import { TOOLS, TOOL_STATUS, runTool } from "../src/server/aiTools.js";
import { clearCookie, createLoginLimiter, issueSession, loadAuthConfig, loginPage, readCookie, SESSION_COOKIE, sessionCookie, validSession, verifyPassword } from "../src/server/auth.js";

const cfg = loadConfig();
const root = resolve("dist-web");
const port = Number(process.env.PORT ?? 5173);
const host = process.env.HOST ?? "127.0.0.1";
const hosts = allowedHosts(port, process.env.CFO_ALLOWED_HOSTS);
const db = await openDb(cfg.dataDir);
const client = cfg.missing.length ? null : new PluggyClient(cfg.clientId, cfg.clientSecret);
const auth = loadAuthConfig();
const ai = loadAiConfig();
const rates = createRatesCache();
const aiLimit = createRateLimit(Number(process.env.AI_MAX_PER_HOUR ?? 60), 3_600_000);
const logins = createLoginLimiter();
/** Atrás do Caddy (docker compose): o IP real e o HTTPS vêm nos cabeçalhos X-Forwarded-*. */
const trustProxy = process.env.TRUST_PROXY === "1";
const loopback = ["127.0.0.1", "localhost", "::1"].includes(host);
if (!loopback && !auth && process.env.CFO_ALLOW_OPEN !== "1") {
  console.error(
    `Recusado: HOST=${host} expõe o app na rede sem senha. Defina CFO_PASSWORD_HASH e CFO_SESSION_SECRET (npm run password) ou use HOST=127.0.0.1.`,
  );
  process.exit(1);
}
/** Arquivos que o navegador busca sem cookie (manifesto e ícones da PWA). Nenhum tem dado seu. */
const PUBLIC_FILES = /^\/(manifest\.webmanifest|sw\.js|favicon\.(svg|ico)|icon[\w-]*\.(png|svg)|apple-touch-icon[\w-]*\.png)$/;
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};
/** Identificador opaco do único usuário deste app. Vai para a Pluggy, então nunca e-mail ou CPF. */
const CLIENT_USER_ID = "cfo-pessoal";
const log = (msg: string) => console.log(`[${new Date().toISOString()}] ${msg}`);

const events = createEventHub();
/** Motivo do pedido mais recente, para a tela dizer de onde veio a atualização. */
let reason = "início";

const scheduler = createSyncScheduler(async () => {
  if (!client) return;
  const itemIds = await knownItemIds(db, cfg.itemIds);
  if (itemIds.length === 0) return;
  const startedAt = new Date().toISOString();
  events.publish({ type: "sync-start", reason });
  try {
    const r = await runSync({ db, client, itemIds, includePending: cfg.includePending });
    log(`sincronizado: ${r.inserted} novas, ${r.updated} atualizadas, ${r.markedRemoved} removidas na origem`);
    for (const w of r.warnings) log(`aviso: ${w}`);
    if (process.env.CNPJ_LOOKUP !== "0") {
      const n = await resolveCnpjNames(db).catch(() => null);
      if (n?.looked || n?.waiting) log(`nomes fantasia: ${n.looked} consultados, ${n.found} com nome, falhas ${JSON.stringify(n.failed)}, ${n.waiting} esperando`);
    }
    const pushed = await sendPushes(db, { subject: pushSubject() }).catch((e: Error) => (log(`notificações: ${e.message}`), null));
    if (pushed?.notes) log(`notificações: ${pushed.notes} aviso(s) para ${pushed.devices} aparelho(s)`);
    const ok = r.items.every((i) => i.ok);
    await recordSyncRun(db, startedAt, ok, r).catch(() => undefined);
    // Primeiro aviso sem o id do item na frente, para a tela mostrar o motivo.
    const problem = ok
      ? undefined
      : r.warnings
          .find((w) => w.includes("falhou"))
          ?.replace(/^[0-9a-f-]{36}: /, "")
          .replace(/\.+$/, "");
    events.publish({ type: "ledger", reason, inserted: r.inserted, updated: r.updated, removed: r.markedRemoved, ok, problem });
  } catch (e) {
    events.publish({ type: "sync-error", message: (e as Error).message });
    throw e;
  }
}, log);

const sync = {
  ...scheduler,
  schedule(why: string) {
    reason = why;
    scheduler.schedule(why);
  },
  now(why = "pedido da tela") {
    reason = why;
    return scheduler.now();
  },
};

/** Vários eventos do webhook costumam chegar juntos (item/updated e transactions/created): viram uma leitura só. */
let pending: ReturnType<typeof setTimeout> | null = null;
function scheduleSoon(why: string, ms = 10_000) {
  reason = why;
  if (pending) clearTimeout(pending);
  pending = setTimeout(() => {
    pending = null;
    sync.schedule(why);
  }, ms);
}

/** Depois de uma escrita pela tela, as outras abas e o celular também recarregam. */
const changed = (why: string) => events.publish({ type: "ledger", reason: why, inserted: 0, updated: 0, removed: 0, ok: true });

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/** Corpo cru com teto de tamanho: a assinatura do webhook é sobre os bytes exatos. */
async function readBody(req: IncomingMessage, limit = 64 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw Object.assign(new Error("corpo grande demais"), { status: 413 });
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

const clientIp = (req: IncomingMessage) =>
  (trustProxy ? String(req.headers["x-forwarded-for"] ?? "").split(",")[0]!.trim() : "") || req.socket.remoteAddress || "?";
const isHttps = (req: IncomingMessage) => (trustProxy && req.headers["x-forwarded-proto"] === "https") || process.env.CFO_COOKIE_SECURE === "1";

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://local");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "same-origin");
    res.setHeader("x-frame-options", "DENY");

    // Login: só existe quando há senha configurada (servidor na internet).
    if (auth) {
      const signedIn = validSession(auth, readCookie(req.headers.cookie, SESSION_COOKIE));
      if (url.pathname === "/login" && req.method === "GET") {
        if (signedIn) return void res.writeHead(303, { location: "/" }).end();
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return void res.end(loginPage());
      }
      if (url.pathname === "/login" && req.method === "POST") {
        const ip = clientIp(req);
        const page = (status: number, msg: string) => {
          res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
          res.end(loginPage(msg));
        };
        const origin = String(req.headers.origin ?? "");
        if (origin && origin !== `https://${req.headers.host}` && origin !== `http://${req.headers.host}`) return page(403, "Pedido de outro site.");
        if (logins.blocked(ip)) return page(429, "Muitas tentativas. Espere 15 minutos.");
        const password = new URLSearchParams((await readBody(req, 4096)).toString("utf8")).get("password") ?? "";
        if (!verifyPassword(password, auth.passwordHash)) {
          logins.fail(ip);
          log(`login recusado de ${ip}`);
          await new Promise((r) => setTimeout(r, 600));
          return page(401, "Senha incorreta.");
        }
        logins.reset(ip);
        const s = issueSession(auth);
        res.writeHead(303, { location: "/", "set-cookie": sessionCookie(s.value, s.maxAge, isHttps(req)), "cache-control": "no-store" });
        return void res.end();
      }
      if (url.pathname === "/logout" && req.method === "POST") {
        res.writeHead(303, { location: "/login", "set-cookie": clearCookie(isHttps(req)) });
        return void res.end();
      }
      if (!signedIn && !PUBLIC_FILES.test(url.pathname)) {
        if (url.pathname.startsWith("/api/")) return json(res, 401, { error: "Entre com a senha.", login: "/login" });
        return void res.writeHead(302, { location: "/login", "cache-control": "no-store" }).end();
      }
    }

    if (url.pathname === "/api/ledger" && req.method === "GET") {
      const data = await loadLedgerData(db);
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(toWire(data));
      return;
    }

    if (url.pathname === "/api/session" && req.method === "GET") return json(res, 200, { auth: !!auth });

    if (url.pathname === "/api/ai/status" && req.method === "GET") {
      return json(res, 200, ai ? { enabled: true, provider: ai.provider, model: ai.model } : { enabled: false });
    }

    if (url.pathname === "/api/ai/context" && req.method === "GET") {
      const d = buildDashboard(await loadLedgerData(db));
      return json(res, 200, { text: financialContext(d, await rates()) });
    }

    if (url.pathname === "/api/ai/chat") {
      if (req.method !== "POST") return json(res, 405, { error: "Use POST." });
      if (!isTrustedAppRequest(req.headers, hosts)) return json(res, 403, { error: "Pedido fora do app." });
      if (!ai) return json(res, 503, { error: "Assistente desligado: defina AI_API_KEY (Ollama Cloud) ou AI_BASE_URL e AI_MODEL no .env." });
      if (!aiLimit()) return json(res, 429, { error: "Muitas perguntas na última hora. Espere um pouco." });
      const body = JSON.parse((await readBody(req, 256 * 1024)).toString("utf8") || "{}") as { messages?: unknown };
      const messages = cleanMessages(body.messages);
      if (!messages) return json(res, 400, { error: "Conversa inválida: a última mensagem precisa ser sua." });
      const d = buildDashboard(await loadLedgerData(db));
      const context = financialContext(d, await rates());
      const abort = new AbortController();
      res.on("close", () => abort.abort());
      const tools = { specs: TOOLS, run: (name: string, args: unknown) => runTool(d, name, args), label: (n: string) => TOOL_STATUS[n] ?? n };
      const stream = chatStream(ai, context, messages, fetch, abort.signal, tools);
      // Primeiro evento antes do cabeçalho: um erro do provedor ainda vira JSON com status certo.
      const first = await stream.next();
      // NDJSON: uma linha por evento, {"t":"text"|"status","v":"..."}.
      res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" });
      const send = (e: unknown) => res.write(JSON.stringify(e) + "\n");
      if (!first.done) send(first.value);
      try {
        for await (const ev of stream) send(ev);
      } catch (e) {
        if (!abort.signal.aborted) send({ t: "error", v: (e as Error).message });
      }
      return void res.end();
    }

    if (url.pathname === "/api/events" && req.method === "GET") {
      events.attach(res);
      return;
    }

    if (url.pathname === "/api/sync") {
      if (req.method !== "POST") return json(res, 405, { error: "Use POST." });
      if (!isTrustedAppRequest(req.headers, hosts)) return json(res, 403, { error: "Pedido fora do app." });
      if (!client) return json(res, 503, { error: `Faltam no .env: ${cfg.missing.join(", ")}.` });
      await sync.now("botão atualizar");
      const last = events.last;
      return json(res, 200, last && last.type === "ledger" ? last : { ok: last?.type !== "sync-error" });
    }

    const mutation = mutationFor(url.pathname, {});
    if (mutation !== null) {
      if (req.method !== "POST") return json(res, 405, { error: "Use POST." });
      if (!isTrustedAppRequest(req.headers, hosts)) return json(res, 403, { error: "Pedido fora do app." });
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}") as Record<string, unknown>;
      const job = mutationFor(url.pathname, body)!;
      if ("error" in job) return json(res, 400, { error: job.error });
      const r = await sync.exclusive(() => job(db));
      changed(MUTATION_REASON[url.pathname]!);
      return json(res, 200, r);
    }

    if (url.pathname === "/api/connect-token" || url.pathname === "/api/items") {
      if (req.method !== "POST") return json(res, 405, { error: "Use POST." });
      if (!isTrustedAppRequest(req.headers, hosts)) return json(res, 403, { error: "Pedido fora do app." });
      if (!client) return json(res, 503, { error: `Faltam no .env: ${cfg.missing.join(", ")}.` });
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}") as { itemId?: unknown };

      if (url.pathname === "/api/connect-token") {
        // Itens do MeuPluggy não aceitam atualização manual: renovar é conectar de novo, sem updateItem.
        const accessToken = await client.createConnectToken({ clientUserId: CLIENT_USER_ID });
        return json(res, 200, { accessToken });
      }

      // /api/items: o item que o Pluggy Connect devolveu. Relido na API antes de entrar na lista.
      if (!isItemId(body.itemId)) return json(res, 400, { error: "itemId inválido." });
      const item = await client.item(body.itemId);
      const added = await addItemId(db, item.id);
      await sync.now("banco conectado");
      return json(res, 200, { added, status: item.status });
    }

    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, "") || "index.html";
    const file = join(root, rel);
    if (!file.startsWith(root)) {
      res.writeHead(403).end();
      return;
    }
    const body = await readFile(file).catch(() => readFile(join(root, "index.html")));
    res.writeHead(200, { "content-type": types[extname(file)] ?? "text/html; charset=utf-8" });
    res.end(body);
  } catch (e) {
    const status = (e as { status?: number }).status ?? 500;
    if (res.headersSent) return void res.end();
    if (req.url?.startsWith("/api/")) return json(res, [400, 404, 413, 429].includes(status) ? status : 502, { error: (e as Error).message });
    res.writeHead(500, { "content-type": "text/plain; charset=utf-8" }).end(`Erro: ${(e as Error).message}`);
  }
}).listen(port, host, () =>
  log(`CFO pessoal em http://${host}:${port}${auth ? " (com senha)" : ""}${ai ? `; assistente: ${ai.provider}, ${ai.model}` : "; assistente desligado (AI_API_KEY ou AI_MODEL)"}`),
);

if (cfg.webhookPort !== null) {
  if (!client || cfg.webhookSecrets.length === 0) {
    log("webhook desligado: precisa de PLUGGY_CLIENT_ID, PLUGGY_CLIENT_SECRET e PLUGGY_WEBHOOK_SECRET no .env");
  } else {
    const handle = createWebhookHandler({
      clientId: cfg.clientId,
      secrets: cfg.webhookSecrets,
      fetchItem: (id) => client.item(id),
      addItem: async (id) => void (await addItemId(db, id)),
      removeItem: (id) => removeItemId(db, id),
      scheduleSync: (why) => scheduleSoon(`webhook: ${why}`),
      log,
    });
    createServer(async (req, res) => {
      if (req.method !== "POST" || new URL(req.url ?? "/", "http://local").pathname !== "/webhooks/pluggy") {
        res.writeHead(404).end();
        return;
      }
      let raw: Buffer;
      try {
        raw = await readBody(req);
      } catch {
        res.writeHead(413).end();
        return;
      }
      const sig = req.headers["x-pluggy-signature"];
      const r = handle(raw, Array.isArray(sig) ? sig[0] : sig);
      // Responde antes de processar: a Pluggy conta como falha o que passa de 10 segundos.
      res.writeHead(r.status, { "content-type": "application/json" }).end(JSON.stringify({ received: r.status === 200 }));
      r.after?.().catch((e) => log(`webhook: ${(e as Error).message}`));
    }).listen(cfg.webhookPort, host, () => log(`webhook em http://${host}:${cfg.webhookPort}/webhooks/pluggy (exponha só esta porta, por HTTPS)`));
  }
}

// Busca periódica: funciona sem túnel nem webhook. O MeuPluggy lê os bancos uma vez por dia, então
// perguntar à Pluggy de poucas em poucas horas traz essa leitura logo depois que ela acontece.
if (client && cfg.autoSyncHours > 0) {
  const every = cfg.autoSyncHours * 3_600_000;
  setTimeout(() => sync.schedule("ao iniciar o servidor"), 3_000).unref();
  setInterval(() => sync.schedule(`automática, a cada ${cfg.autoSyncHours} h`), every).unref();
  log(`sincronização automática a cada ${cfg.autoSyncHours} h (AUTO_SYNC_HOURS=0 desliga)`);
}
