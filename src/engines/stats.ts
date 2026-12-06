import type { Cents } from "../domain/money.js";

/**
 * Percentil com interpolação linear (o mesmo que percentile_cont do Postgres), em bigint.
 * p entre 0 e 1. A fração é resolvida em pontos base para não passar por float em dinheiro.
 */
export function percentile(values: Cents[], p: number): Cents {
  if (values.length === 0) throw new Error("percentile: lista vazia");
  if (!(p >= 0 && p <= 1)) throw new Error("percentile: p deve estar entre 0 e 1");
  const s = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const rankBP = BigInt(Math.round(p * (s.length - 1) * 10_000));
  const lo = Number(rankBP / 10_000n);
  const fracBP = rankBP % 10_000n;
  const a = s[lo]!;
  const b = s[Math.min(lo + 1, s.length - 1)]!;
  return a + ((b - a) * fracBP) / 10_000n;
}

export function mean(values: Cents[]): Cents {
  if (values.length === 0) throw new Error("mean: lista vazia");
  return values.reduce((x, y) => x + y, 0n) / BigInt(values.length);
}
