/** CNPJ nas transações: validação e extração, sem rede nem banco (roda também no navegador). */
import type { Tx } from "../domain/types.js";

export interface CnpjInfo {
  /** Nome fantasia; null quando a empresa não tem um registrado. */
  fantasia: string | null;
  razao: string | null;
  /** Data da consulta (ISO). */
  at: string;
}

/** Dígitos verificadores do CNPJ (módulo 11). */
export function isValidCnpj(d: string): boolean {
  if (!/^\d{14}$/.test(d) || /^(\d)\1{13}$/.test(d)) return false;
  const calc = (len: number) => {
    const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const s = w.reduce((acc, wi, i) => acc + wi * Number(d[i]), 0);
    const r = s % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return calc(12) === Number(d[12]) && calc(13) === Number(d[13]);
}

/** CNPJ da transação: o que a Pluggy mandou ou o que aparece na descrição. */
export function cnpjOf(t: Pick<Tx, "description" | "merchantCnpj">): string | null {
  const fromMerchant = t.merchantCnpj?.replace(/\D/g, "");
  if (fromMerchant && isValidCnpj(fromMerchant)) return fromMerchant;
  for (const m of t.description.matchAll(/\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/g)) {
    const d = m[0].replace(/\D/g, "");
    if (isValidCnpj(d)) return d;
  }
  return null;
}

/** Só o nome fantasia de cada CNPJ, para a tela. */
export function fantasiaNames(cache: Record<string, CnpjInfo>): Record<string, string> {
  return Object.fromEntries(Object.entries(cache).flatMap(([k, v]) => (v.fantasia ? [[k, v.fantasia]] : [])));
}
