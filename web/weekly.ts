import { useMemo } from "react";
import type { Dashboard } from "../src/demo/pipeline";
import { weeklySummary, type WeeklySummary } from "../src/engines/plans";
import { categoryLabel } from "../src/ledger/categories";
import { addDays, parseDate, type ISODate } from "../src/domain/dates";
import { compact } from "./format";
import { useSpend } from "./useSpend";

const KEY = "cfo.weekly";
interface Pref {
  on: boolean;
  /** Segunda-feira da última semana avisada. */
  last?: string;
}

const read = (): Pref => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "") as Pref;
  } catch {
    return { on: false };
  }
};
const write = (p: Pref) => localStorage.setItem(KEY, JSON.stringify(p));

/** Segunda-feira da semana de uma data. */
export const mondayOf = (d: ISODate): ISODate => addDays(d, -((parseDate(d).getUTCDay() + 6) % 7));

export function useWeekly(d: Dashboard): WeeklySummary {
  const { entries, asOf } = useSpend(d);
  return useMemo(() => weeklySummary(entries, asOf, d.built.input.scheduled), [entries, asOf, d]);
}

export const notificationsSupported = () => typeof window !== "undefined" && "Notification" in window && "serviceWorker" in navigator;
export const weeklyOn = () => notificationsSupported() && read().on && Notification.permission === "granted";

export function summaryText(w: WeeklySummary, hidden: boolean): { title: string; body: string } {
  if (hidden) return { title: "Seu resumo da semana", body: "Abra o app para ver quanto saiu e o que vence nos próximos dias." };
  const parts = [`Saíram ${compact(w.total)} nos últimos 7 dias`];
  if (w.top) parts.push(`mais em ${categoryLabel(w.top.category)} (${compact(w.top.total)})`);
  const next = w.upcoming.length
    ? `Vencem ${compact(w.upcomingTotal)} até ${parseDate(addDays(w.to, 7)).getUTCDate()}/${parseDate(addDays(w.to, 7)).getUTCMonth() + 1}.`
    : "Nada vence nos próximos 7 dias.";
  return { title: "Sua semana", body: `${parts.join(", ")}. ${next}` };
}

async function show(w: WeeklySummary, hidden: boolean) {
  const { title, body } = summaryText(w, hidden);
  const reg = await navigator.serviceWorker.ready;
  await reg.showNotification(title, { body, icon: "./icon.svg", tag: "cfo-weekly", data: { url: "./#revisao" } });
}

/** Liga o aviso: pede permissão e mostra o primeiro na hora, para a pessoa ver como fica. */
export async function enableWeekly(w: WeeklySummary, hidden: boolean): Promise<"on" | "denied" | "unsupported"> {
  if (!notificationsSupported()) return "unsupported";
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return "denied";
  write({ on: true, last: mondayOf(w.to) });
  await show(w, hidden);
  return "on";
}

export const disableWeekly = () => write({ ...read(), on: false });

/**
 * Chamado ao abrir o app: se o aviso está ligado e ainda não saiu nesta semana (a partir de segunda),
 * mostra o resumo. Sem servidor de push, o aviso depende de o app ser aberto na semana.
 */
export async function maybeNotifyWeekly(w: WeeklySummary, hidden: boolean) {
  if (!weeklyOn()) return;
  const p = read();
  const monday = mondayOf(w.to);
  if (p.last === monday) return;
  write({ on: true, last: monday });
  await show(w, hidden).catch(() => undefined);
}
