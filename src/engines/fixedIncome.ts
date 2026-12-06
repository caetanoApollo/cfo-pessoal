/**
 * Receita fixa informada pelo usuário, como o pagamento que cai todo último dia útil do mês.
 * Entra na projeção como receita certa, porque foi o usuário quem afirmou; não depende de a
 * detecção automática ter visto três ocorrências.
 */
import { type Cents } from "../domain/money.js";
import { addDays, diffDays, parseDate, toISO, type ISODate } from "../domain/dates.js";
import type { Tx } from "../domain/types.js";
import type { ScheduledItem } from "./projection.js";

export interface FixedIncome {
  key: string;
  label: string;
  amount: Cents;
  rule: "last_business_day";
  /** Trecho da descrição que identifica o crédito no extrato (sem acento e caixa). */
  match: string;
}

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Receita avulsa numa data. Com replacesFixed, ela é o pagamento do mês da receita fixa de mesmo
 * texto (ex.: dezembro com décimo, R$ 16 mil no dia 17 em vez de R$ 8 mil no último dia útil).
 */
export interface OneOffIncome {
  key: string;
  date: ISODate;
  amount: Cents;
  label: string;
  match: string;
  replacesFixed: boolean;
}

/** Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher). */
export function easter(year: number): ISODate {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Dias sem expediente bancário nacional: feriados nacionais, carnaval (segunda e terça),
 * Sexta-feira Santa, Corpus Christi e 31 de dezembro. Feriados municipais e estaduais ficam de fora.
 */
export function bankHolidays(year: number): Set<ISODate> {
  const fixed = ["01-01", "04-21", "05-01", "09-07", "10-12", "11-02", "11-15", "11-20", "12-25", "12-31"].map((md) => `${year}-${md}`);
  const e = easter(year);
  return new Set([...fixed, addDays(e, -48), addDays(e, -47), addDays(e, -2), addDays(e, 60)]);
}

export function isBusinessDay(d: ISODate): boolean {
  const wd = parseDate(d).getUTCDay();
  return wd !== 0 && wd !== 6 && !bankHolidays(Number(d.slice(0, 4))).has(d);
}

export function lastBusinessDay(year: number, month: number): ISODate {
  let d = toISO(new Date(Date.UTC(year, month, 0)));
  while (!isBusinessDay(d)) d = addDays(d, -1);
  return d;
}

/** Já recebido quando há crédito com a descrição esperada entre 7 dias antes e 3 dias depois. */
export function receivedNear(fi: FixedIncome, txs: Tx[], expected: ISODate): boolean {
  const m = norm(fi.match);
  return txs.some((t) => !t.removedAt && t.amount > 0n && norm(t.description).includes(m) && diffDays(t.date, expected) >= -3 && diffDays(t.date, expected) <= 7);
}

export function expandFixedIncomes(list: FixedIncome[], txs: Tx[], from: ISODate, to: ISODate, oneOffs: OneOffIncome[] = []): ScheduledItem[] {
  const out: ScheduledItem[] = [];
  for (const o of oneOffs) {
    if (o.date < from || o.date > to) continue;
    if (receivedNear({ match: o.match } as FixedIncome, txs, o.date)) continue;
    out.push({ id: `avulsa:${o.key}`, date: o.date, amount: o.amount, label: o.label, certain: true });
  }
  for (const fi of list) {
    const replacedMonths = new Set(oneOffs.filter((o) => o.replacesFixed && norm(o.match) === norm(fi.match)).map((o) => o.date.slice(0, 7)));
    let y = Number(from.slice(0, 4));
    let mo = Number(from.slice(5, 7));
    for (;;) {
      const d = lastBusinessDay(y, mo);
      if (d > to) break;
      if (d >= from && !replacedMonths.has(d.slice(0, 7)) && !receivedNear(fi, txs, d)) out.push({ id: `fix:${fi.key}:${d}`, date: d, amount: fi.amount, label: fi.label, certain: true });
      if (++mo > 12) (mo = 1), y++;
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** Para não contar duas vezes quando a detecção automática também achar a mesma receita. */
export function coveredByFixed(list: FixedIncome[], description: string): boolean {
  const d = norm(description);
  return list.some((fi) => d.includes(norm(fi.match)));
}
