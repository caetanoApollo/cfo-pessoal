import { abs, formatBRL, type Cents } from "../src/domain/money";
import { parseDate, toLocalDate, type ISODate } from "../src/domain/dates";
import type { TxKind } from "../src/domain/types";

export const brl = formatBRL;

const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const WEEKDAYS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

/** "R$ 7,6 mil" para eixos e rótulos curtos. */
export function compact(v: Cents): string {
  const reais = Number(v) / 100;
  const a = Math.abs(reais);
  const sign = reais < 0 ? "-" : "";
  if (a >= 1_000_000) return `${sign}R$ ${(a / 1_000_000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mi`;
  if (a >= 1000) return `${sign}R$ ${(a / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil`;
  return `${sign}R$ ${a.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}`;
}

export const day = (d: ISODate) => String(parseDate(d).getUTCDate()).padStart(2, "0");
export const monthShort = (d: ISODate) => MONTHS[parseDate(d).getUTCMonth()]!;
export const weekday = (d: ISODate) => WEEKDAYS[parseDate(d).getUTCDay()]!;
export const dayMonth = (d: ISODate) => `${parseDate(d).getUTCDate()} ${monthShort(d)}`;
export const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`;

/**
 * "6 dez às 11:09" no horário de Brasília. O instante vem do banco em UTC ("...T14:09:00Z"): cortar a
 * string mostraria a hora de Londres. Sem fuso no texto, já é hora local e só é formatado.
 */
export function syncLabel(iso: string, timeZone = "America/Sao_Paulo"): string {
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(iso)) {
    const dt = new Date(iso);
    if (!Number.isNaN(dt.getTime())) {
      const time = new Intl.DateTimeFormat("pt-BR", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(dt);
      return `${dayMonth(toLocalDate(dt, timeZone))} às ${time}`;
    }
  }
  const [date, time] = iso.split("T");
  return `${dayMonth(date!)} às ${time!.slice(0, 5)}`;
}

/** Aceita "1.234,56", "1234,56" ou "1234.56". */
export function parseBRLInput(s: string): Cents | null {
  const clean = s.replace(/[R$\s]/g, "");
  if (!clean) return null;
  // Com vírgula, o formato é brasileiro. Sem vírgula, "5.000" e "1.234.567" são milhares; "12.5" é decimal.
  const normalized = clean.includes(",")
    ? clean.replace(/\./g, "").replace(",", ".")
    : /^\d{1,3}(\.\d{3})+$/.test(clean)
      ? clean.replace(/\./g, "")
      : clean;
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!m) return null;
  return BigInt(m[1]!) * 100n + BigInt((m[2] ?? "").padEnd(2, "0") || "0");
}

export const KIND_LABEL: Record<TxKind, string> = {
  expense: "Despesa",
  income: "Receita",
  transfer_internal: "Transferência",
  card_payment: "Fatura",
  investment_move: "Investimento",
  refund: "Estorno",
  unclassified: "Sem classe",
};

export const pct = (part: Cents, whole: Cents) => (whole === 0n ? 0 : Number((abs(part) * 10000n) / abs(whole)) / 100);
