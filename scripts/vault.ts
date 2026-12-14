/**
 * Cofre do modo GitHub Pages (ver src/vault/vault.ts e deploy/pages/README.md).
 *
 *   npm run vault -- sync   ARQUIVO   abre o cofre (ou cria um novo), sincroniza com a Pluggy e grava
 *   npm run vault -- export ARQUIVO   copia o banco local (data/cfo) para um cofre novo
 *   npm run vault -- import ARQUIVO   copia o cofre para o banco local (substitui data/cfo)
 *   npm run vault -- backup ARQUIVO   copia o banco local para um JSON com gzip, SEM criptografia,
 *                                     para abrir no app do Pages (Cofre, Trazer os dados do computador)
 *
 * A frase-senha vem de CFO_PASSPHRASE ou é pedida no terminal.
 *
 * No GitHub Actions de um repositório público, o log é público: aqui só saem contagens, nunca
 * valores, nomes de bancos, estabelecimentos ou ids.
 */
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { loadConfig } from "../src/config.js";
import { openDb, readSchema, tablesOf, type Db } from "../src/db/db.js";
import { PluggyClient } from "../src/ingest/pluggy.js";
import { runSync } from "../src/ingest/job.js";
import { resolveCnpjNames } from "../src/ingest/cnpj.js";
import { knownItemIds } from "../src/ingest/items.js";
import { refreshItems } from "../src/ingest/refresh.js";
import { pushSubject, sendPushes } from "../src/notify/send.js";
import { widgetSummary } from "../src/widget/summary.js";
import { loadLedgerData } from "../src/data/load.js";
import { buildDashboard } from "../src/demo/pipeline.js";
import { deriveKey, dumpDb, restoreDb, saltOf, seal, unseal, type VaultKey } from "../src/vault/vault.js";

const [cmd, file] = process.argv.slice(2);
if (!cmd || !file || !["sync", "export", "import", "backup"].includes(cmd)) {
  console.error("Uso: npm run vault -- sync|export|import|backup ARQUIVO");
  process.exit(1);
}

async function passphrase(confirm: boolean): Promise<string> {
  const env = process.env.CFO_PASSPHRASE;
  if (env) return env;
  if (!process.stdin.isTTY) throw new Error("Defina CFO_PASSPHRASE.");
  const ask = (q: string) =>
    new Promise<string>((resolve) => {
      process.stdout.write(q);
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.setEncoding("utf8");
      let s = "";
      const on = (ch: string) => {
        if (ch === "\r" || ch === "\n") {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off("data", on);
          process.stdout.write("\n");
          resolve(s);
        } else if (ch === "\u0003") process.exit(130);
        else if (ch === "\u007f") s = s.slice(0, -1);
        else s += ch;
      };
      process.stdin.on("data", on);
    });
  const p = await ask("Frase-senha do cofre: ");
  if (confirm && (await ask("Repita: ")) !== p) throw new Error("As frases não conferem.");
  return p;
}

const MIN = 20;
const tables = tablesOf(await readSchema());

async function openVault(pass: string): Promise<{ db: Db; key: VaultKey; fresh: boolean }> {
  const db = await openDb(undefined, "");
  if (!existsSync(file!)) return { db, key: await deriveKey(pass), fresh: true };
  const bytes = new Uint8Array(await readFile(file!));
  const key = await deriveKey(pass, saltOf(bytes));
  await restoreDb(db, tables, await unseal(key, bytes));
  return { db, key, fresh: false };
}

async function save(db: Db, key: VaultKey) {
  await writeFile(file!, await seal(key, await dumpDb(db, tables)));
}

if (cmd === "sync") {
  const cfg = loadConfig();
  if (cfg.missing.length) throw new Error(`Faltam variáveis: ${cfg.missing.join(", ")}.`);
  const pass = await passphrase(false);
  if (pass.length < MIN) {
    // Frase recusada vai ter de ser trocada, então dizer o tamanho dela não enfraquece a nova.
    const words = pass.trim().split(/\s+/).filter(Boolean).length;
    throw new Error(`A frase-senha que chegou tem ${pass.length} caracteres e ${words} palavra(s); o mínimo é ${MIN} caracteres.`);
  }
  const { db, key, fresh } = await openVault(pass);
  const itemIds = await knownItemIds(db, cfg.itemIds);
  if (!itemIds.length) throw new Error("Nenhum item do MeuPluggy: defina PLUGGY_ITEM_IDS nos secrets do repositório.");
  if (fresh) console.log("Cofre novo: lendo o último ano de todas as contas.");
  const client = new PluggyClient(cfg.clientId, cfg.clientSecret);
  if (!fresh && process.env.PLUGGY_REFRESH !== "0") {
    try {
      const u = await refreshItems(db, client, itemIds);
      const codes = Object.entries(u.codes).map(([k, v]) => `${v} ${k}`).join(", ");
      console.log(`Atualização pedida à Pluggy: ${u.asked} banco(s)${codes ? ` (${codes})` : ""}, ${u.skipped} pulado(s), ${u.finished} terminado(s), ${u.stillUpdating} ainda lendo.`);
    } catch (e) {
      console.error(`Pedido de atualização à Pluggy falhou (${(e as Error).name}).`);
    }
  }
  const r = await runSync({ db, client, itemIds, includePending: cfg.includePending, full: fresh });
  const failed = r.items.filter((i) => !i.ok).length;
  console.log(`Bancos lidos: ${r.items.length - failed} de ${r.items.length}. Lançamentos: ${r.inserted} novos, ${r.updated} atualizados, ${r.markedRemoved} removidos na origem.`);
  if (process.env.CNPJ_LOOKUP !== "0") {
    const n = await resolveCnpjNames(db);
    // Só contagens e códigos HTTP: o log é público.
    const why = Object.entries(n.failed).map(([k, v]) => `${v} com ${k}`).join(", ");
    if (n.looked) console.log(`Nomes fantasia: ${n.looked} consultados, ${n.found} com nome${why ? `, falhas: ${why}` : ""}${n.waiting ? `, ${n.waiting} esperando nova tentativa` : ""}.`);
  }
  if (process.env.PUSH !== "0") {
    try {
      const p = await sendPushes(db, { subject: pushSubject() });
      if (p.devices) console.log(`Notificações: ${p.notes} aviso(s), ${p.delivered} entregue(s) ao serviço de push, ${p.removed} aparelho(s) removido(s), ${p.failed} falha(s).`);
    } catch (e) {
      // Aviso que falhou não pode impedir de gravar o cofre. Só o tipo do erro: o log é público.
      console.error(`Notificações não enviadas (${(e as Error).name}).`);
    }
  }
  // Resumo sem criptografia para o widget do iPhone (src/widget/summary.ts diz o que vai nele).
  if (process.env.SUMMARY_FILE) {
    try {
      const d = buildDashboard(await loadLedgerData(db));
      await writeFile(process.env.SUMMARY_FILE, JSON.stringify(widgetSummary(d)));
      console.log("Resumo do widget pronto.");
    } catch (e) {
      console.error(`Resumo do widget não gerado (${(e as Error).name}).`);
    }
  }
  await save(db, key);
  await db.close();
  if (failed) {
    console.error(`${failed} banco(s) não foram lidos. Os dados deles ficam como na última leitura.`);
    process.exitCode = 2;
  }
} else if (cmd === "backup") {
  if (existsSync(file)) throw new Error(`${file} já existe; apague antes.`);
  const src = await openDb(loadConfig().dataDir, "");
  const json = new TextEncoder().encode(JSON.stringify(await dumpDb(src, tables)));
  await src.close();
  const gz = new Uint8Array(await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
  await writeFile(file, gz, { mode: 0o600 });
  console.log(`Backup em ${file}. Ele não é criptografado: depois de abrir no app, apague.`);
} else if (cmd === "export") {
  const pass = await passphrase(true);
  if (pass.length < MIN) throw new Error(`Use uma frase-senha de pelo menos ${MIN} caracteres (5 palavras aleatórias, por exemplo).`);
  if (existsSync(file)) throw new Error(`${file} já existe; apague antes para criar um cofre novo.`);
  const src = await openDb(loadConfig().dataDir, "");
  await save(src, await deriveKey(pass));
  await src.close();
  console.log(`Cofre criado em ${file}.`);
} else {
  const pass = await passphrase(false);
  const { db } = await openVault(pass);
  const dst = await openDb(loadConfig().dataDir, "");
  await restoreDb(dst, tables, await dumpDb(db, tables));
  await dst.close();
  await db.close();
  console.log("Banco local substituído pelo conteúdo do cofre.");
}
