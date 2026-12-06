/** Dinheiro sempre em centavos, inteiro de precisão arbitrária. Nunca float. */
export type Cents = bigint;

export const ZERO: Cents = 0n;

/** Converte um texto como "1234.56", "-0.5" ou "10" em centavos. Rejeita mais de 2 casas. */
export function parseCents(input: string): Cents {
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!m) throw new Error(`Valor monetário inválido: "${input}"`);
  const sign = m[1] === "-" ? -1n : 1n;
  const whole = BigInt(m[2]!);
  const frac = BigInt((m[3] ?? "").padEnd(2, "0") || "0");
  return sign * (whole * 100n + frac);
}

/** Converte um number vindo de JSON (ex.: API da Pluggy) em centavos, arredondando ao centavo. */
export function centsFromNumber(value: number): Cents {
  if (!Number.isFinite(value)) throw new Error(`Número inválido: ${value}`);
  // Arredonda o módulo para que débito e crédito de mesmo valor deem centavos simétricos.
  const rounded = BigInt(Math.round(Math.abs(value) * 100));
  return value < 0 ? -rounded : rounded;
}

export function abs(v: Cents): Cents {
  return v < 0n ? -v : v;
}

export function sum(values: Iterable<Cents>): Cents {
  let total = 0n;
  for (const v of values) total += v;
  return total;
}

export function min(a: Cents, b: Cents): Cents {
  return a < b ? a : b;
}

export function max(a: Cents, b: Cents): Cents {
  return a > b ? a : b;
}

/** Formata em reais, ex.: -123456n vira "-R$ 1.234,56". */
export function formatBRL(v: Cents): string {
  const negative = v < 0n;
  const a = abs(v);
  const reais = (a / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const centavos = (a % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}R$ ${reais},${centavos}`;
}

/** Divide total em n partes inteiras, distribuindo o resto nas primeiras, sem perder centavo. */
export function splitEvenly(total: Cents, n: number): Cents[] {
  if (!Number.isInteger(n) || n <= 0) throw new Error("n deve ser inteiro positivo");
  const count = BigInt(n);
  const base = total / count;
  const rest = total % count; // mesmo sinal de total
  const step = rest < 0n ? -1n : 1n;
  const restAbs = Number(abs(rest));
  return Array.from({ length: n }, (_, i) => (i < restAbs ? base + step : base));
}
