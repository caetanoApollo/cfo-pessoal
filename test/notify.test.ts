import { describe, expect, it } from "vitest";
import { buildDemoData } from "../src/demo/dataset.js";
import { buildDashboard, type Dashboard } from "../src/demo/pipeline.js";
import { planNotes } from "../src/notify/plan.js";
import { DEFAULT_PUSH_PREFS, addSubscription, ensureVapid, generateVapid, pushInfo, removeSubscription, endpointId, loadSubs } from "../src/notify/store.js";
import { openDb } from "../src/db/db.js";
import { sendPushes, pushSubject } from "../src/notify/send.js";
import { mutationFor } from "../src/server/mutations.js";
import type { Tx } from "../src/domain/types.js";

const base = () => buildDashboard(buildDemoData("2026-12-04"));
const withTx = (d: Dashboard, t: Partial<Tx>): Dashboard => {
  const acc = d.data.accounts.find((a) => a.type === "checking")!.id;
  const tx = { id: "novo-1", accountId: acc, date: d.data.today, amount: -15000n, description: "POSTO EXEMPLO", kind: "expense", categoryId: "fuel", ...t } as Tx;
  return { ...d, txs: [...d.txs, tx] };
};

describe("planNotes", () => {
  it("na primeira vez só marca o que existe, sem enxurrada", () => {
    const d = base();
    const r = planNotes(d, { ...DEFAULT_PUSH_PREFS, resumo: false, alertas: false }, {}, 10);
    expect(r.notes).toEqual([]);
    expect(r.state.seen!.length).toBeGreaterThan(0);
  });

  it("avisa um gasto novo com nome, valor e quanto sobra hoje", () => {
    const d = base();
    const first = planNotes(d, { ...DEFAULT_PUSH_PREFS, resumo: false, alertas: false }, {}, 10).state;
    const r = planNotes(withTx(d, {}), { ...DEFAULT_PUSH_PREFS, resumo: false, alertas: false }, first, 10);
    expect(r.notes).toHaveLength(1);
    expect(r.notes[0]!.title).toMatch(/R\$ 150,00/);
    expect(r.notes[0]!.url).toBe("./#transacoes");
    // Não repete no próximo sync.
    expect(planNotes(withTx(d, {}), { ...DEFAULT_PUSH_PREFS, resumo: false, alertas: false }, r.state, 10).notes).toEqual([]);
  });

  it("sem valores, o texto não mostra quantias", () => {
    const d = base();
    const first = planNotes(d, DEFAULT_PUSH_PREFS, {}, 10).state;
    const r = planNotes(withTx(d, {}), { ...DEFAULT_PUSH_PREFS, valores: false }, first, 10);
    expect(r.notes.length).toBeGreaterThan(0);
    for (const n of r.notes) expect(`${n.title} ${n.body}`).not.toMatch(/R\$/);
  });

  it("resumo da manhã sai uma vez por dia, a partir das 8h", () => {
    const d = base();
    const prefs = { ...DEFAULT_PUSH_PREFS, gastos: false, alertas: false };
    expect(planNotes(d, prefs, { seen: [] }, 7).notes).toEqual([]);
    const r = planNotes(d, prefs, { seen: [] }, 9);
    expect(r.notes.map((n) => n.tag)).toEqual(["cfo-resumo"]);
    expect(planNotes(d, prefs, r.state, 15).notes).toEqual([]);
  });

  it("aviso de teste depois de inscrever um aparelho", () => {
    const r = planNotes(base(), { ...DEFAULT_PUSH_PREFS, resumo: false, alertas: false }, { seen: [], test: true }, 3);
    expect(r.notes[0]!.tag).toBe("cfo-teste");
    expect(r.state.test).toBe(false);
  });
});

describe("store e envio", () => {
  const sub = { endpoint: "https://push.exemplo/abc", keys: { p256dh: "BPk", auth: "x" } };

  it("gera VAPID P-256 e não expõe a chave privada nem o endereço na tela", async () => {
    const k = await generateVapid();
    expect(Buffer.from(k.publicKey, "base64url")).toHaveLength(65);
    expect(Buffer.from(k.privateKey, "base64url")).toHaveLength(32);
    const db = await openDb(undefined, "");
    await ensureVapid(db);
    await addSubscription(db, sub, "iPhone");
    const info = await pushInfo(db);
    expect(JSON.stringify(info)).not.toContain("push.exemplo");
    expect(JSON.stringify(info)).not.toContain((await ensureVapid(db)).privateKey);
    expect(info.devices[0]!.id).toBe(await endpointId(sub.endpoint));
    await removeSubscription(db, info.devices[0]!.id);
    expect(await loadSubs(db)).toEqual([]);
    await db.close();
  });

  it("valida a inscrição na rota", () => {
    expect("error" in (mutationFor("/api/notify/subscribe", { subscription: { endpoint: "http://x" }, label: "a" }) as object)).toBe(true);
    expect(typeof mutationFor("/api/notify/subscribe", { subscription: sub, label: "iPhone" })).toBe("function");
    expect("error" in (mutationFor("/api/notify/prefs", { gastos: "sim" }) as object)).toBe(true);
  });

  it("envia, tira aparelho que o serviço diz que sumiu e guarda o estado", async () => {
    const db = await openDb(undefined, "");
    await ensureVapid(db);
    await addSubscription(db, sub, "iPhone");
    await addSubscription(db, { ...sub, endpoint: "https://push.exemplo/morto" }, "Android");
    const sent: string[] = [];
    const r = await sendPushes(db, {
      subject: "https://exemplo.github.io/app/",
      send: async (s, payload) => {
        if (s.endpoint.endsWith("morto")) throw Object.assign(new Error("gone"), { statusCode: 410 });
        sent.push(JSON.parse(payload).tag);
      },
    });
    expect(r.removed).toBe(1);
    expect(sent).toContain("cfo-teste");
    expect((await loadSubs(db)).map((s) => s.label)).toEqual(["iPhone"]);
    // O teste não repete.
    const again: string[] = [];
    await sendPushes(db, { subject: "x", send: async (_s, p) => void again.push(JSON.parse(p).tag) });
    expect(again).not.toContain("cfo-teste");
    await db.close();
  });

  it("contato do envio aponta para a página do app no Actions", () => {
    expect(pushSubject({ GITHUB_REPOSITORY: "Dono/app" })).toBe("https://dono.github.io/app/");
    expect(pushSubject({ VAPID_SUBJECT: "mailto:x@exemplo.com" })).toBe("mailto:x@exemplo.com");
  });
});
