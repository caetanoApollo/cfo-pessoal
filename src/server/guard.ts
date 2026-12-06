/**
 * Proteção das rotas locais que escrevem ou gastam a credencial (/api/connect-token, /api/items).
 * O servidor escuta em 127.0.0.1, mas qualquer site aberto no navegador consegue mandar POST para
 * localhost, e um domínio que resolve para 127.0.0.1 (DNS rebinding) passa pelo Host. Por isso:
 * Host precisa estar na lista, Origin precisa ser o próprio app e o corpo precisa ser JSON, o que
 * força o preflight de CORS que este servidor nunca aprova.
 */
export function allowedHosts(port: number, extra: string | undefined): Set<string> {
  const base = ["127.0.0.1", "localhost", ...(extra ?? "").split(",").map((s) => s.trim()).filter(Boolean)];
  return new Set(base.flatMap((h) => (h.includes(":") ? [h] : [h, `${h}:${port}`])));
}

export function isTrustedAppRequest(headers: Record<string, string | string[] | undefined>, hosts: Set<string>): boolean {
  const host = String(headers.host ?? "");
  const origin = String(headers.origin ?? "");
  const type = String(headers["content-type"] ?? "");
  if (!hosts.has(host)) return false;
  if (origin !== `http://${host}` && origin !== `https://${host}`) return false;
  return type.split(";")[0]!.trim() === "application/json";
}
