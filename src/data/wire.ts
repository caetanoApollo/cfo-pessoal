/** JSON com bigint: centavos viajam como {"$c":"123"} para não perder precisão. */
export function toWire(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? { $c: v.toString() } : v));
}

export function fromWire<T>(text: string): T {
  return JSON.parse(text, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 1 && typeof v.$c === "string" ? BigInt(v.$c) : v)) as T;
}
