/**
 * Sondagem de dados: baixa por item, em JSON, o que o MeuPluggy devolve de fato.
 * Responde as perguntas que decidem o desenho dos módulos seguintes:
 *   investimentos vêm? com operações ou só posição? faturas trazem parcelas futuras?
 *   quão boa é a categoria da Pluggy? quantas descrições chegam truncadas?
 * Rode em dois dias seguidos e compare: transações sumiram ou mudaram de ID?
 *
 * Uso: PLUGGY_CLIENT_ID=... PLUGGY_CLIENT_SECRET=... PLUGGY_ITEM_IDS=a,b npm run probe
 * Saída em probe-out/<data>/<item>/*.json (fora do git). Os JSONs têm dado pessoal: não compartilhe.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { PluggyClient } from "../src/ingest/pluggy.js";

const { PLUGGY_CLIENT_ID, PLUGGY_CLIENT_SECRET, PLUGGY_ITEM_IDS } = process.env;
if (!PLUGGY_CLIENT_ID || !PLUGGY_CLIENT_SECRET || !PLUGGY_ITEM_IDS) {
  console.error("Defina PLUGGY_CLIENT_ID, PLUGGY_CLIENT_SECRET e PLUGGY_ITEM_IDS (veja .env.example).");
  process.exit(1);
}

const client = new PluggyClient(PLUGGY_CLIENT_ID, PLUGGY_CLIENT_SECRET);
const today = new Date();
const iso = (d: Date) => d.toISOString().slice(0, 10);
const from = iso(new Date(today.getTime() - 90 * 86_400_000));
const to = iso(today);
const outRoot = `probe-out/${to}`;

async function save(dir: string, name: string, data: unknown) {
  await mkdir(dir, { recursive: true });
  await writeFile(`${dir}/${name}.json`, JSON.stringify(data, null, 2));
}

async function tryFetch<T>(label: string, fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn();
  } catch (e) {
    return { error: `${label}: ${(e as Error).message}` };
  }
}

for (const itemId of PLUGGY_ITEM_IDS.split(",").map((s) => s.trim()).filter(Boolean)) {
  const dir = `${outRoot}/${itemId}`;
  console.log(`Item ${itemId}`);
  await save(dir, "item", await tryFetch("item", () => client.item(itemId)));
  const accounts = await tryFetch("accounts", () => client.accounts(itemId));
  await save(dir, "accounts", accounts);
  if (Array.isArray(accounts)) {
    for (const a of accounts) {
      const txs = await tryFetch("transactions", () => client.transactions(a.id, from, to));
      await save(dir, `transactions-${a.id}`, txs);
      await save(dir, `bills-${a.id}`, await tryFetch("bills", () => client.bills(a.id)));
      console.log(`  conta ${a.name} (${a.type}/${a.subtype ?? "-"}): ${Array.isArray(txs) ? txs.length : "erro"} transações`);
    }
  }
  const inv = await tryFetch("investments", () => client.investments(itemId));
  await save(dir, "investments", inv);
  await save(dir, "loans", await tryFetch("loans", () => client.loans(itemId)));
  console.log(`  investimentos: ${Array.isArray(inv) ? inv.length : "erro ou não suportado"}`);
}
console.log(`Pronto. Arquivos em ${outRoot}`);
