/** Datas de calendário como "YYYY-MM-DD", sem fuso horário, para não deslocar dia por UTC. */
export type ISODate = string;

const RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseDate(d: ISODate): Date {
  const m = RE.exec(d);
  if (!m) throw new Error(`Data inválida: "${d}"`);
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (dt.toISOString().slice(0, 10) !== d) throw new Error(`Data inexistente: "${d}"`);
  return dt;
}

export function toISO(dt: Date): ISODate {
  return dt.toISOString().slice(0, 10);
}

export function addDays(d: ISODate, n: number): ISODate {
  const dt = parseDate(d);
  dt.setUTCDate(dt.getUTCDate() + n);
  return toISO(dt);
}

/** Soma meses preservando o dia quando possível; senão usa o último dia do mês de destino. */
export function addMonths(d: ISODate, n: number): ISODate {
  const dt = parseDate(d);
  const day = dt.getUTCDate();
  dt.setUTCDate(1);
  dt.setUTCMonth(dt.getUTCMonth() + n);
  const last = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
  dt.setUTCDate(Math.min(day, last));
  return toISO(dt);
}

/**
 * Data de calendário local de um instante ISO (ex.: "2026-03-05T02:30:00.000Z" vira "2026-03-04"
 * em São Paulo). Cortar a string em UTC jogaria compras da noite para o dia seguinte.
 */
export function toLocalDate(instant: string | Date, timeZone = "America/Sao_Paulo"): ISODate {
  if (typeof instant === "string" && /^\d{4}-\d{2}-\d{2}$/.test(instant)) return instant;
  const dt = typeof instant === "string" ? new Date(instant) : instant;
  if (Number.isNaN(dt.getTime())) throw new Error(`Instante inválido: ${String(instant)}`);
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(dt);
}

/** Diferença em dias inteiros: b menos a. */
export function diffDays(a: ISODate, b: ISODate): number {
  return Math.round((parseDate(b).getTime() - parseDate(a).getTime()) / 86_400_000);
}

export function monthOf(d: ISODate): string {
  return d.slice(0, 7);
}

/** Lista de datas de start até end, ambas inclusive. */
export function eachDay(start: ISODate, end: ISODate): ISODate[] {
  const out: ISODate[] = [];
  const n = diffDays(start, end);
  for (let i = 0; i <= n; i++) out.push(addDays(start, i));
  return out;
}
