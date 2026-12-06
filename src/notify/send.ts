/**
 * Envia os avisos depois de cada sync (GitHub Actions no modo Pages, ou o servidor local).
 * O conteúdo vai criptografado para cada aparelho (Web Push); o serviço de push da Apple ou do
 * Google só vê o tamanho. Endereços que o serviço diz que não existem mais saem da lista.
 */
import { sendNotification } from "web-push";
import type { Db } from "../db/db.js";
import { setSetting } from "../db/repo.js";
import { loadLedgerData } from "../data/load.js";
import { buildDashboard } from "../demo/pipeline.js";
import { badgeCount, planNotes, type Note } from "./plan.js";
import { loadPrefs, loadPushState, loadSubs, SETTING_PUSH_STATE, SETTING_PUSH_SUBS, SETTING_PUSH_VAPID, type PushSubscriptionRecord, type VapidKeys } from "./store.js";
import { getSetting } from "../db/repo.js";

export interface SendResult {
  devices: number;
  notes: number;
  delivered: number;
  removed: number;
  failed: number;
}

type Sender = (sub: PushSubscriptionRecord, payload: string, vapid: VapidKeys, subject: string, topic: string) => Promise<void>;

const defaultSender: Sender = async (sub, payload, vapid, subject, topic) => {
  await sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, payload, {
    vapidDetails: { subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
    TTL: 12 * 3600,
    urgency: "normal",
    // Mesmo tópico substitui o aviso que ainda não foi entregue (ex.: aparelho desligado).
    topic,
  });
};

const hourIn = (now: Date, timeZone = "America/Sao_Paulo") => Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(now));

/** Tópico do Web Push: até 32 caracteres do alfabeto base64 de URL. */
const topicOf = (tag: string) => tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || "cfo";

export async function sendPushes(db: Db, opts: { subject: string; now?: Date; send?: Sender }): Promise<SendResult> {
  const subs = await loadSubs(db);
  const vapid = await getSetting<VapidKeys>(db, SETTING_PUSH_VAPID);
  const empty = { devices: subs.length, notes: 0, delivered: 0, removed: 0, failed: 0 };
  if (!subs.length || !vapid) return empty;
  const now = opts.now ?? new Date();
  const d = buildDashboard(await loadLedgerData(db, now));
  const { notes, state } = planNotes(d, await loadPrefs(db), await loadPushState(db), hourIn(now), now);
  const r: SendResult = { ...empty, notes: notes.length };
  const count = badgeCount(d, now);
  const dead = new Set<string>();
  const send = opts.send ?? defaultSender;
  for (const n of notes)
    for (const s of subs) {
      if (dead.has(s.endpoint)) continue;
      try {
        await send(s, JSON.stringify({ ...n, count } satisfies Note), vapid, opts.subject, topicOf(n.tag));
        r.delivered++;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) dead.add(s.endpoint);
        else r.failed++;
      }
    }
  if (dead.size) {
    await setSetting(db, SETTING_PUSH_SUBS, subs.filter((s) => !dead.has(s.endpoint)));
    r.removed = dead.size;
  }
  // O estado avança mesmo se um envio falhou: melhor perder um aviso que repetir a cada sync.
  await setSetting(db, SETTING_PUSH_STATE, state);
  return r;
}

/** Contato que o serviço de push exige (a Apple recusa localhost). No Actions, a página do app. */
export function pushSubject(env: Record<string, string | undefined> = process.env): string {
  if (env.VAPID_SUBJECT) return env.VAPID_SUBJECT;
  const repo = env.GITHUB_REPOSITORY;
  if (repo && repo.includes("/")) {
    const [owner, name] = repo.split("/");
    return `https://${owner!.toLowerCase()}.github.io/${name}/`;
  }
  return "https://github.com/";
}
