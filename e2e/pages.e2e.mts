/**
 * Teste de ponta a ponta do modo GitHub Pages, num Chromium de verdade, com a API do GitHub
 * simulada. Roda no CI antes do deploy (npm run e2e) e localmente.
 *
 * Gera um cofre com a Pluggy falsa dos testes, faz o build do app para o Pages em dois modos
 * (cofre no próprio repositório e cofre num repositório privado) e confere: frase errada, abrir,
 * token, edição gravada com conflito no meio, versões anteriores com restauração, telas sem erro.
 *
 * Navegador: o Chromium do Playwright. Se ele estiver em outro lugar, PW_CHROMIUM=/caminho.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFile, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { chromium, type BrowserContext, type Route } from "playwright";
import { openDb, readSchema, tablesOf } from "../src/db/db.js";
import { PluggyClient } from "../src/ingest/pluggy.js";
import { runSync } from "../src/ingest/job.js";
import { deriveKey, dumpDb, seal } from "../src/vault/vault.js";
import { fakeFetch, initialState } from "../test/fake-pluggy.js";

const PASS = "uma frase de teste longa o bastante";
const root = resolve(import.meta.dirname, "..");
const tmp = mkdtempSync(join(tmpdir(), "cfo-e2e-"));
let failures = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FALHOU"} ${what}`);
  if (!ok) failures++;
};

async function makeVault(): Promise<Buffer> {
  const db = await openDb(undefined, "");
  const st = initialState();
  // Um Pix para empresa com CNPJ no texto: o nome sai da BrasilAPI (falsa aqui), buscado pelo navegador.
  st.txs["acc-cc"]!.push({
    id: "cc-pix-loja", accountId: "acc-cc", date: "2026-03-20T03:00:00.000Z", amount: 80, type: "DEBIT",
    description: "PIX 42.591.651/0001-43 PAGAMENTO", status: "POSTED", category: null, creditCardMetadata: null,
  });
  const client = new PluggyClient("id", "secret", { fetch: fakeFetch(st), sleep: async () => {} });
  await runSync({ db, client, itemIds: ["item-sic", "item-nu"], now: new Date("2026-03-31T15:00:00-03:00") });
  // Como no sync do Actions: a BrasilAPI recusou (403) e o CNPJ ficou esperando.
  await db.query(
    "INSERT INTO app_setting (key, value) VALUES ('cnpj_failures', $1)",
    [JSON.stringify({ "42591651000143": { at: "2026-03-31T18:00:00.000Z", tries: 1, reason: "403" } })],
  );
  await db.query("INSERT INTO app_setting (key, value) VALUES ('reserve_cents', '50000') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value");
  const file = Buffer.from(await seal(await deriveKey(PASS), await dumpDb(db, tablesOf(await readSchema()))));
  await db.close();
  return file;
}

function build(dataRepo: string): string {
  const out = join(tmp, `dist-${dataRepo ? "priv" : "pub"}`);
  execFileSync("npx", ["vite", "build", "--outDir", out, "--emptyOutDir", "--logLevel", "error"], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, VITE_CFO_REPO: "dono/app", VITE_CFO_DATA_REPO: dataRepo, VITE_CFO_WORKFLOW_REF: "main" },
  });
  return out;
}

const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".webmanifest": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };
function serve(dir: string): Promise<{ url: string; close: () => void }> {
  const srv = createServer((q, s) => {
    let p = join(dir, decodeURIComponent((q.url ?? "/").split("?")[0]!));
    if (p.endsWith("/")) p += "index.html";
    readFile(p, (e, d) => {
      if (e) return s.writeHead(404).end();
      s.writeHead(200, { "content-type": TYPES[extname(p)] ?? "application/octet-stream" }).end(d);
    });
  });
  return new Promise((ok) => srv.listen(0, () => ok({ url: `http://localhost:${(srv.address() as { port: number }).port}/`, close: () => srv.close() })));
}

const blobSha = (b: Buffer) => createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${b.length}\0`), b])).digest("hex");

/** GitHub falso: cofre, history/, permissões e o disparo do sync. */
function fakeGitHub(ctx: BrowserContext, opts: { dataRepo: string; vault: Buffer }) {
  const files = new Map<string, Buffer>([["cfo.enc", opts.vault], ["history/2026-03-30.enc", opts.vault]]);
  const gh = { puts: 0, conflicts: 0, conflictNext: true, files, needsAuth: opts.dataRepo !== "dono/app" };
  const base = `/repos/${opts.dataRepo}`;
  return ctx
    .route("https://api.github.com/**", async (route: Route) => {
      const r = route.request();
      const u = new URL(r.url());
      const cors = { "access-control-allow-origin": "*" };
      const json = (status: number, body: unknown) => route.fulfill({ status, headers: cors, contentType: "application/json", body: JSON.stringify(body) });
      const authed = !!(await r.headerValue("authorization"));
      if (gh.needsAuth && u.pathname.startsWith(base) && !authed) return json(404, { message: "Not Found" });
      if (u.pathname === base || u.pathname === "/repos/dono/app") return json(200, { permissions: { push: true } });
      if (u.pathname === `${base}/contents/history` && r.method() === "GET")
        return json(200, [...files.keys()].filter((k) => k.startsWith("history/")).map((k) => ({ name: k.slice(8), size: files.get(k)!.length, type: "file" })));
      const m = /^\/repos\/[^/]+\/[^/]+\/contents\/(.+)$/.exec(u.pathname);
      if (m && u.pathname.startsWith(base)) {
        const path = decodeURIComponent(m[1]!);
        if (r.method() === "GET") return files.has(path) ? route.fulfill({ status: 200, headers: cors, body: files.get(path)! }) : json(404, {});
        if (r.method() === "PUT") {
          const body = JSON.parse(r.postData() ?? "{}") as { content: string; sha?: string };
          gh.puts++;
          if (path === "cfo.enc") {
            if (body.sha !== blobSha(files.get(path)!)) return (gh.conflicts++, json(409, {}));
            // Simula o sync gravando no meio da primeira edição: mesmo conteúdo, arquivo novo.
            if (gh.conflictNext) {
              gh.conflictNext = false;
              files.set(path, Buffer.concat([files.get(path)!]));
              files.set(path, Buffer.from(opts.vault));
              gh.conflicts++;
              return json(409, {});
            }
          }
          const next = Buffer.from(body.content, "base64");
          files.set(path, next);
          return json(200, { content: { sha: blobSha(next) } });
        }
      }
      if (u.pathname.endsWith("/dispatches")) return route.fulfill({ status: 204, headers: cors });
      return json(404, {});
    })
    .then(() => gh);
}

async function run(mode: "pub" | "priv", vault: Buffer) {
  const dataRepo = mode === "priv" ? "dono/dados" : "";
  console.log(`\n== cofre ${mode === "priv" ? "em repositório privado" : "no repositório do app"} ==`);
  const dist = build(dataRepo);
  const site = await serve(dist);
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, reducedMotion: "reduce" });
  const gh = await fakeGitHub(ctx, { dataRepo: dataRepo || "dono/app", vault });
  let cnpjCalls = 0;
  await ctx.route("https://brasilapi.com.br/**", (r) => (cnpjCalls++, r.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ nome_fantasia: "LOJA DO TESTE", razao_social: "TESTE LTDA" }) })));
  const p = await ctx.newPage();
  const errors: string[] = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (m) => {
    // 404 e 409 são respostas esperadas do GitHub falso.
    if (m.type() === "error" && !/status of 40[49]/.test(m.text())) errors.push(m.text());
  });
  p.on("dialog", (d) => void d.accept());

  await p.goto(site.url);
  await p.waitForSelector(".unlock-card");
  if (mode === "priv") {
    await p.fill('input[aria-label="Frase-senha"]', PASS);
    await p.click("button[type=submit]");
    await p.waitForSelector('input[aria-label="Token do GitHub"]');
    check(true, "repositório privado pede o token antes de abrir");
    await p.fill('input[aria-label="Token do GitHub"]', "github_pat_teste");
  }
  await p.fill('input[aria-label="Frase-senha"]', "frase errada que não abre nada");
  await p.click("button[type=submit]");
  await p.waitForSelector("[role=alert]");
  check(/Frase-senha errada/.test(await p.locator("[role=alert]").innerText()), "frase errada é recusada");
  await p.fill('input[aria-label="Frase-senha"]', PASS);
  if (mode === "priv") await p.fill('input[aria-label="Token do GitHub"]', "github_pat_teste");
  await p.click("button[type=submit]");
  await p.waitForSelector("main.screen", { timeout: 60_000 });
  check(true, "abre com a frase certa");

  await p.reload();
  await p.waitForSelector("main.screen", { timeout: 60_000 });
  check((await p.locator(".unlock-card").count()) === 0, "abre sozinho depois de recarregar (lembrar)");

  if (mode === "pub") {
    await p.click('.desk-tool[aria-label="Cofre"]');
    await p.fill('.vault-panel input[aria-label="Token do GitHub"]', "github_pat_teste");
    await p.click(".vault-panel .btn-primary");
    await p.waitForSelector("text=Configurado neste aparelho");
    await p.click(".vault-panel >> text=Fechar");
  }

  // Edição gravada, com o sync gravando no meio.
  await p.goto(`${site.url}#planejar`);
  await p.waitForSelector("#reserva");
  await p.click('#reserva button:has-text("Alterar")');
  await p.fill("#reserva input", "1234");
  await p.click('#reserva button:has-text("Salvar reserva")');
  await p.waitForSelector('#reserva button:has-text("Alterar")', { timeout: 30_000 });
  check(/1\.234/.test(await p.locator("#reserva").innerText()) && gh.conflicts >= 1, "edição gravada depois de um conflito com o sync");

  // Versões anteriores: restaurar volta a reserva e guarda a versão atual antes.
  await p.click('.desk-tool[aria-label="Cofre"]');
  await p.click('.vault-panel button:has-text("Ver versões")');
  await p.waitForSelector(".versions li");
  await p.click('.versions li >> nth=0 >> button:has-text("Restaurar")');
  await p.waitForSelector("text=Restaurado:", { timeout: 30_000 });
  const saved = [...gh.files.keys()].some((k) => k.includes("antes-de-restaurar"));
  await p.click(".vault-panel >> text=Fechar");
  await p.waitForSelector("#reserva");
  check(saved && /500/.test(await p.locator("#reserva").innerText()), "restaurar versão guarda a atual e volta os dados");

  // Conta a receber criada pela tela, gravada no cofre.
  await p.click('[aria-labelledby="recv-h"] button:has-text("Nova conta")');
  await p.fill('[aria-labelledby="recv-h"] input[placeholder^="Site"]', "Teste e2e a receber");
  await p.fill('[aria-labelledby="recv-h"] input[placeholder="1.500"]', "777");
  await p.click('[aria-labelledby="recv-h"] button:has-text("Registrar")');
  await p.waitForSelector('[aria-labelledby="recv-h"] .goal-name:has-text("Teste e2e a receber")', { timeout: 30_000 });
  check(true, "conta a receber registrada pela tela");

  // Bem fora do banco entra no patrimônio.
  await p.goto(`${site.url}#patrimonio`);
  await p.waitForSelector("#manual-h");
  await p.click('[aria-labelledby="manual-h"] button:has-text("Adicionar")');
  await p.fill('[aria-labelledby="manual-h"] input[placeholder^="Fiesta"]', "Carro e2e");
  await p.fill('[aria-labelledby="manual-h"] input[placeholder="30.000"]', "30000");
  await p.click('[aria-labelledby="manual-h"] button[type=submit]');
  await p.waitForSelector('[aria-labelledby="manual-h"] li:has-text("Carro e2e")', { timeout: 30_000 });
  check(/Bens fora do banco/.test(await p.locator("main.screen").innerText()), "bem fora do banco aparece na composição do patrimônio");
  // Capturas no tamanho do iPhone, só quando pedidas (dados falsos do teste).
  if (process.env.E2E_SHOTS && mode === "pub") {
    const vp = p.viewportSize();
    await p.setViewportSize({ width: 402, height: 874 });
    await p.locator('[aria-labelledby="manual-h"]').screenshot({ path: `${process.env.E2E_SHOTS}/manual.png` });
    await p.goto(`${site.url}#planejar`);
    await p.waitForSelector("#recv-h");
    await p.locator('[aria-labelledby="recv-h"]').screenshot({ path: `${process.env.E2E_SHOTS}/receber.png` });
    await p.goto(`${site.url}#revisao`);
    await p.waitForSelector("#rv-dec");
    await p.evaluate("window.scrollTo(0, 0)");
    await p.screenshot({ path: `${process.env.E2E_SHOTS}/revisao.png`, fullPage: true });
    await p.goto(`${site.url}#patrimonio`);
    await p.waitForSelector("#manual-h");
    await p.click('[aria-labelledby="manual-h"] button:has-text("Editar")');
    await p.locator('[aria-labelledby="manual-h"]').screenshot({ path: `${process.env.E2E_SHOTS}/manual-form.png` });
    if (vp) await p.setViewportSize(vp);
  }

  for (const route of ["inicio", "transacoes", "analise", "planejar", "investimentos", "patrimonio", "revisao", "saude"]) {
    await p.goto(`${site.url}#${route}`);
    await p.waitForSelector("main.screen h1");
  }
  check(/Sicredi|Nubank/.test(await p.locator("main.screen").innerText()), "tela Saúde dos dados lista os bancos");

  // Nome pelo CNPJ buscado pelo navegador, que a BrasilAPI aceita, e gravado no cofre.
  await p.goto(`${site.url}#transacoes`);
  await p.waitForFunction(() => document.body.innerText.toLowerCase().includes("loja do teste"), null, { timeout: 20_000 });
  check(cnpjCalls === 1, "nome da loja pelo CNPJ buscado pelo aparelho, uma vez");

  // Versão nova publicada com o app aberto: puxar para baixo recarrega o app na mesma tela.
  if (mode === "pub") {
    await p.goto(`${site.url}#planejar`);
    await p.waitForSelector("main.screen h1");
    writeFileSync(join(dist, "version.json"), JSON.stringify({ build: "versao-nova" }));
    // O gesto de verdade: toque, arrasto de 200 px para baixo e soltar.
    await p.evaluate("window.scrollTo(0, 0)");
    await p.evaluate(`(async () => {
      const at = (y) => new Touch({ identifier: 1, target: document.body, clientX: 200, clientY: y });
      const fire = (type, y) =>
        document.body.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: y === null ? [] : [at(y)], changedTouches: [at(y ?? 400)] }));
      fire("touchstart", 200);
      for (let y = 220; y <= 400; y += 20) {
        fire("touchmove", y);
        await new Promise((r) => requestAnimationFrame(r));
      }
      fire("touchend", null);
    })()`);
    await p.waitForURL(/[?&]v=versao-nova/, { timeout: 15_000 });
    await p.waitForSelector("main.screen h1");
    check(/#planejar$/.test(p.url()) && (await p.locator(".unlock-card").count()) === 0, "puxar para baixo carrega a versão nova do app, na mesma tela");
  }

  if (mode === "pub") {
    // Face ID: autenticador virtual com PRF (o Chromium simula a passkey do aparelho).
    const cdp = await ctx.newCDPSession(p);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true },
    });
    await p.click('.desk-tool[aria-label="Cofre"]');
    await p.selectOption(".lock-row select", "1");
    await p.click('.vault-panel button:has-text("Abrir com Face ID")');
    await p.fill('input[aria-label="Frase-senha para ligar o Face ID"]', PASS);
    await p.click('.vault-panel button:has-text("Ligar")');
    await p.waitForSelector("text=Face ID ligado neste aparelho", { timeout: 30_000 });
    // Simula 2 minutos fora do app: a saída gravada ao recarregar é trocada por uma antiga.
    await p.addInitScript(() => localStorage.setItem("cfo-hidden-at", String(Date.now() - 120_000)));
    await p.reload();
    await p.waitForSelector(".unlock-card");
    check(true, "tranca depois do tempo fora do app, mesmo com a chave lembrada");
    await p.click('button:has-text("Abrir com Face ID")');
    await p.waitForSelector("main.screen", { timeout: 60_000 });
    check(true, "abre com Face ID (passkey com PRF)");
  }
  check(errors.length === 0, `sem erros no console${errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""}`);

  await browser.close();
  site.close();
}

const vault = await makeVault();
await run("pub", vault);
await run("priv", vault);
if (failures) {
  console.error(`\n${failures} verificação(ões) falharam.`);
  process.exit(1);
}
console.log("\nTudo certo.");
