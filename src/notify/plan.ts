/**
 * Quais avisos mandar agora, a partir do painel já calculado. Função pura: recebe o que já foi
 * avisado e devolve os avisos e o estado novo. Quem envia é src/notify/send.ts.
 */
import type { Dashboard } from "../demo/pipeline.js";
import { addDays, type ISODate } from "../domain/dates.js";
import { abs, formatBRL, type Cents } from "../domain/money.js";
import { budgetStatus } from "../engines/plans.js";
import { spendEntries } from "../engines/analysis.js";
import { categoryLabel } from "../ledger/categories.js";
import { displayName } from "../ledger/names.js";
import type { PushPrefs, PushState } from "./store.js";
import { connectionProblem, consentDays, hoursSince } from "../data/health.js";
import { lastClosedMonth } from "../engines/monthClose.js";
import { weeklyReview, weekKey } from "../engines/review.js";

/** Situações do item na Pluggy, em português. */
export const STATUS_TEXT: Record<string, string> = {
  LOGIN_ERROR: "O banco recusou o acesso. Reconecte a conta no MeuPluggy.",
  OUTDATED: "O banco parou de atualizar. Abra o MeuPluggy e atualize a conexão.",
  WAITING_USER_INPUT: "O banco pede uma confirmação sua no MeuPluggy.",
  WAITING_USER_ACTION: "O banco pede uma ação sua no MeuPluggy.",
  USER_AUTHORIZATION_EXPIRED: "A autorização expirou. Renove no MeuPluggy.",
};

export interface Note {
  /** Avisos com a mesma tag se substituem no aparelho. */
  tag: string;
  title: string;
  body: string;
  /** Tela que abre ao tocar. */
  url: string;
  /** Número no ícone do app (o que precisa da sua atenção). */
  count?: number;
}

/** Número do ícone: o que está para revisar mais os bancos com problema. */
export function badgeCount(d: Dashboard, now: Date = new Date()): number {
  return d.pending.length + (d.data.health?.connections ?? []).filter((c) => connectionProblem(c, now)).length;
}

/** Hora do aviso da revisão da semana, no domingo (horário de Brasília). */
export const WEEKLY_HOUR = 18;
/** Hora em que o resumo do dia pode sair (horário de Brasília). */
export const DAILY_HOUR = 8;
/** Gastos mais antigos que isso não viram aviso (o banco às vezes manda lançamentos atrasados). */
const RECENT_DAYS = 3;
/** Vencimentos a partir deste valor viram alerta. */
const DUE_MIN: Cents = 5000n;
const MAX_SEEN = 600;
const MAX_ALERT_KEYS = 300;

const MONTH_LONG = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const dm = (d: ISODate) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
const list = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} e ${xs.at(-1)}`);

export function planNotes(d: Dashboard, prefs: PushPrefs, state: PushState, hourLocal: number, now: Date = new Date()): { notes: Note[]; state: PushState } {
  const today = d.data.today;
  const money = (v: Cents) => (prefs.valores ? formatBRL(v) : "");
  const withValue = (text: string, v: Cents) => (prefs.valores ? `${text} ${formatBRL(v)}` : text);
  const names = d.data.names ?? {};
  const cnpj = d.data.cnpjNames ?? {};
  const nameOf = (t: Dashboard["txs"][number]) => displayName(t, names, cnpj);
  const notes: Note[] = [];
  const next: PushState = { ...state, alerts: [...(state.alerts ?? [])] };
  const left = d.daily.leftToday;
  const leftText = prefs.valores ? (left > 0n ? `Hoje ainda dá para gastar ${formatBRL(left)}.` : "O valor de hoje já foi usado.") : "";

  if (state.test) {
    notes.push({ tag: "cfo-teste", title: "Notificações ligadas", body: "Este aparelho vai receber os avisos do CFO pessoal.", url: "./#inicio" });
    next.test = false;
  }

  // Gastos novos desde o último sync.
  const recent = d.txs.filter((t) => !t.removedAt && t.kind === "expense" && t.amount < 0n && t.date >= addDays(today, -RECENT_DAYS));
  if (state.seen === undefined) {
    // Primeira vez: só marca o que já existe, para não chegar uma enxurrada de avisos.
    next.seen = recent.map((t) => t.id);
  } else {
    const seen = new Set(state.seen);
    const fresh = recent.filter((t) => !seen.has(t.id)).sort((a, b) => (a.amount < b.amount ? -1 : 1));
    next.seen = [...state.seen, ...fresh.map((t) => t.id)].slice(-MAX_SEEN);
    if (prefs.gastos && fresh.length === 1) {
      const t = fresh[0]!;
      notes.push({
        tag: "cfo-gastos",
        title: prefs.valores ? `${nameOf(t)} · ${formatBRL(abs(t.amount))}` : `Gasto novo: ${nameOf(t)}`,
        body: [`${categoryLabel(t.categoryId)} · ${d.accountNames[t.accountId] ?? "conta"}.`, leftText].filter(Boolean).join(" "),
        url: "./#transacoes",
      });
    } else if (prefs.gastos && fresh.length > 1) {
      const total = fresh.reduce((s, t) => s + abs(t.amount), 0n);
      const top = fresh.slice(0, 3).map((t) => withValue(nameOf(t), abs(t.amount)));
      const more = fresh.length > 3 ? [`mais ${fresh.length - 3}`] : [];
      notes.push({
        tag: "cfo-gastos",
        title: prefs.valores ? `${fresh.length} gastos novos · ${formatBRL(total)}` : `${fresh.length} gastos novos`,
        body: [`${list([...top, ...more])}.`, leftText].filter(Boolean).join(" "),
        url: "./#transacoes",
      });
    }
  }

  // Resumo da manhã.
  if (prefs.resumo && hourLocal >= DAILY_HOUR && state.daily !== today) {
    next.daily = today;
    const due = d.built.input.scheduled.filter((s) => s.amount < 0n && s.date >= today && s.date <= addDays(today, 1));
    const dueText = due.length
      ? `Vence ${due[0]!.date === today ? "hoje" : "amanhã"}: ${list(due.slice(0, 2).map((s) => withValue(s.label, abs(s.amount))))}.`
      : "Nada vence hoje nem amanhã.";
    const title = !prefs.valores ? "Seu dia" : left > 0n ? `Hoje você pode gastar ${formatBRL(left)}` : "Hoje o valor do dia já acabou";
    const pace = prefs.valores ? `Por dia até ${dm(d.daily.bindingDate)}: ${formatBRL(d.daily.perDay)}. Sua média: ${formatBRL(d.daily.usualPerDay)}.` : "";
    notes.push({ tag: "cfo-resumo", title, body: [pace, dueText].filter(Boolean).join(" "), url: "./#inicio" });
  }

  // Revisão da semana: domingo a partir das 18h, uma vez por semana.
  const isSunday = new Date(`${today}T12:00:00Z`).getUTCDay() === 0;
  if (prefs.resumo && isSunday && hourLocal >= WEEKLY_HOUR && state.weekly !== weekKey(today) && state.seen !== undefined) {
    next.weekly = weekKey(today);
    const entries = spendEntries(d.txs, nameOf, { splits: d.data.splits, tagsOf: (t) => (d.data.tags ?? {})[t.id] ?? [] });
    const r = weeklyReview(d, entries, now);
    const n = r.items.length;
    notes.push({
      tag: "cfo-revisao",
      title: n ? `Revisão da semana: ${n === 1 ? "1 coisa" : `${n} coisas`} para decidir` : "Revisão da semana",
      body: prefs.valores ? `Saiu ${formatBRL(r.week.total)} em gastos nos últimos 7 dias. Leva 2 minutos.` : "Leva 2 minutos.",
      url: "./#revisao",
    });
  }

  // Fechamento do mês anterior: a partir do dia 1, depois das 8h, uma vez por mês.
  const closed = lastClosedMonth(today);
  if (prefs.resumo && hourLocal >= DAILY_HOUR && state.closed !== closed && state.seen !== undefined) {
    next.closed = closed;
    const m = d.months.find((x) => x.month === closed);
    // Só nos primeiros dias do mês; ligado no meio do mês, não avisa o mês passado atrasado.
    if (m && Number(today.slice(8, 10)) <= 3) {
      const name = MONTH_LONG[Number(closed.slice(5, 7)) - 1]!;
      notes.push({
        tag: "cfo-fechamento",
        title: `${name[0]!.toUpperCase()}${name.slice(1)} fechou`,
        body: prefs.valores
          ? `Entrou ${formatBRL(m.income)}, gastou ${formatBRL(m.spent)}, ${m.net >= 0n ? `sobrou ${formatBRL(m.net)}` : `faltou ${formatBRL(-m.net)}`}.`
          : "Veja o resumo do mês.",
        url: `./#fechamento?mes=${closed}`,
      });
    }
  }

  // Alertas, cada um uma vez só.
  if (prefs.alertas) {
    const sent = new Set(next.alerts);
    const alert = (key: string, n: Note) => {
      if (sent.has(key) || notes.length >= 4) return;
      sent.add(key);
      next.alerts!.push(key);
      notes.push(n);
    };
    // Banco com problema vem antes: sem ele os outros números ficam velhos.
    for (const c of d.data.health?.connections ?? []) {
      const problem = connectionProblem(c, now);
      if (problem === "erro") {
        alert(`conn:${c.id}:${c.status}`, {
          tag: `cfo-conn-${c.id}`.slice(0, 64),
          title: `${c.institution}: conexão com problema`,
          body: `${STATUS_TEXT[c.status] ?? `Situação ${c.status}.`} Abra Saúde dos dados para ver o que fazer.`,
          url: "./#saude",
        });
      } else if (problem === "consentimento") {
        const days = consentDays(c, now)!;
        // Avisa com 7 dias e de novo no último dia.
        const step = days <= 1 ? 1 : 7;
        alert(`consent:${c.id}:${c.consentExpiresAt}:${step}`, {
          tag: `cfo-consent-${c.id}`.slice(0, 64),
          title: days < 0 ? `${c.institution}: autorização expirada` : `${c.institution}: autorização vence ${days <= 0 ? "hoje" : days === 1 ? "amanhã" : `em ${days} dias`}`,
          body: "Renove no MeuPluggy para os dados continuarem chegando.",
          url: "./#saude",
        });
      } else if (problem === "parado") {
        const at = c.providerUpdatedAt ?? c.lastSyncAt ?? "";
        alert(`stale:${c.id}:${at}`, {
          tag: `cfo-stale-${c.id}`.slice(0, 64),
          title: `${c.institution}: sem dados novos há ${Math.floor(hoursSince(c, now)! / 24)} dia(s)`,
          body: "O banco não atualizou no MeuPluggy. Abra o MeuPluggy e atualize, ou reconecte a conta.",
          url: "./#saude",
        });
      }
    }
    // Leitura que falhou no último sync (Pluggy fora do ar, item apagado): um aviso por dia.
    const last = d.data.health?.syncs[0];
    for (const i of last?.items ?? []) {
      if (i.ok) continue;
      alert(`read:${i.institution}:${today}`, {
        tag: "cfo-read",
        title: `Falha ao ler ${i.institution === "?" ? "um banco" : i.institution}`,
        body: "O último sync não conseguiu ler este item. Veja Saúde dos dados.",
        url: "./#saude",
      });
    }
    // Aplicação vencendo: com 7 dias e na véspera.
    for (const i of d.data.investments ?? []) {
      if (!i.dueDate || i.dueDate < today) continue;
      const days = Math.round((Date.parse(i.dueDate) - Date.parse(today)) / 86_400_000);
      if (days > 7) continue;
      const step = days <= 1 ? 1 : 7;
      alert(`venc:${i.id}:${i.dueDate}:${step}`, {
        tag: `cfo-venc-${i.id}`.slice(0, 64),
        title: `${i.name} vence ${days === 0 ? "hoje" : days === 1 ? "amanhã" : `em ${days} dias`}`,
        body: prefs.valores ? `Valor hoje ${formatBRL(i.balance)}. Decida onde reaplicar.` : "Decida onde reaplicar.",
        url: "./#investimentos",
      });
    }
    // Provento novo (dos últimos 5 dias, para não avisar o histórico na primeira leitura).
    for (const e of d.data.income ?? []) {
      if (e.date < addDays(today, -5)) continue;
      alert(`prov:${e.id}`, {
        tag: `cfo-prov-${e.id}`.slice(0, 64),
        title: `Provento de ${e.code ?? e.name}`,
        body: prefs.valores ? `${formatBRL(e.amount)} em ${dm(e.date)}.` : `Pago em ${dm(e.date)}.`,
        url: "./#investimentos",
      });
    }
    // Conta a receber: baixa automática recente e atraso (um aviso no dia seguinte ao previsto).
    for (const r of d.receivables ?? []) {
      if (r.paidTxId && r.paidAt && r.paidAt >= addDays(today, -3))
        alert(`receber:${r.id}:pago`, {
          tag: `cfo-receber-${r.id}`.slice(0, 64),
          title: `Recebido: ${r.name}`,
          body: prefs.valores ? `${formatBRL(r.amount)} em ${dm(r.paidAt)}. A conta saiu da lista.` : `Em ${dm(r.paidAt)}. A conta saiu da lista.`,
          url: "./#planejar",
        });
      else if (!r.paidAt && r.due < today && r.due >= addDays(today, -7))
        alert(`receber:${r.id}:${r.due}:atraso`, {
          tag: `cfo-receber-${r.id}`.slice(0, 64),
          title: `Não chegou: ${r.name}`,
          body: prefs.valores ? `${formatBRL(r.amount)} previsto para ${dm(r.due)}.` : `Previsto para ${dm(r.due)}.`,
          url: "./#planejar",
        });
    }
    // Bem ou dívida fora do banco sem conferir há 6 meses: um aviso por valor informado.
    for (const m of d.data.manual ?? []) {
      if (!m.stale) continue;
      alert(`manual:${m.id}:${m.updatedAt}`, {
        tag: `cfo-manual-${m.id}`.slice(0, 64),
        title: `Confira o valor de ${m.name}`,
        body: "Faz 6 meses que você informou. Atualize em Patrimônio, Fora do banco.",
        url: "./#patrimonio",
      });
    }
    for (const s of d.built.input.scheduled) {
      if (s.amount >= 0n || abs(s.amount) < DUE_MIN || s.date < today || s.date > addDays(today, 2)) continue;
      const when = s.date === today ? "hoje" : s.date === addDays(today, 1) ? "amanhã" : `em ${dm(s.date)}`;
      alert(`due:${s.id}:${s.date}`, { tag: `cfo-due-${s.id}`.slice(0, 64), title: `Vence ${when}: ${s.label}`, body: money(abs(s.amount)) || "Abra o app para ver o valor.", url: "./#planejar" });
    }
    const month = today.slice(0, 7);
    const entries = spendEntries(d.txs, nameOf, { splits: d.data.splits, tagsOf: (t) => (d.data.tags ?? {})[t.id] ?? [] });
    for (const b of budgetStatus(entries, d.data.budgets ?? [], month, today)) {
      if (b.state !== "over") continue;
      alert(`budget:${b.category}:${month}`, {
        tag: `cfo-budget-${b.category}`,
        title: `Limite de ${categoryLabel(b.category)} estourado`,
        body: prefs.valores ? `Saiu ${formatBRL(b.spent)} de ${formatBRL(b.available)} neste mês.` : "O gasto do mês passou do limite.",
        url: "./#planejar",
      });
    }
    if (d.daily.perDay < 0n) {
      alert(`reserva:${d.daily.bindingDate}`, {
        tag: "cfo-reserva",
        title: "Saldo abaixo da reserva",
        body: `Pela projeção, em ${dm(d.daily.bindingDate)} o saldo fica abaixo da reserva mínima. Veja o Planejar.`,
        url: "./#planejar",
      });
    }
    next.alerts = next.alerts!.slice(-MAX_ALERT_KEYS);
  }

  return { notes: notes.slice(0, 4), state: next };
}
