/**
 * Login por senha para quando o app roda num servidor na internet (VPS). Em casa, sem
 * CFO_PASSWORD_HASH, nada muda: o servidor continua só em 127.0.0.1 e sem login.
 *
 * - A senha nunca fica no servidor: só o hash scrypt (gerado com `npm run password`).
 * - A sessão é um cookie assinado com HMAC (HttpOnly, SameSite=Strict, Secure atrás de HTTPS),
 *   com validade. Trocar CFO_SESSION_SECRET derruba todas as sessões.
 * - Depois de 5 senhas erradas em 15 minutos, o IP fica bloqueado até a janela passar.
 */
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const N = 2 ** 15;
const R = 8;
const P = 1;
const KEYLEN = 32;
const MAXMEM = 64 * 1024 * 1024;

/** "scrypt:N:r:p:salt:hash", sal e hash em base64url. Sem "$", que o docker compose tentaria expandir. */
export function hashPassword(password: string, salt = randomBytes(16)): string {
  const key = scryptSync(password.normalize("NFKC"), salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return ["scrypt", N, R, P, salt.toString("base64url"), key.toString("base64url")].join(":");
}

export function verifyPassword(password: string, stored: string): boolean {
  const [alg, n, r, p, salt, hash] = stored.split(":");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64url");
  const got = scryptSync(password.normalize("NFKC"), Buffer.from(salt, "base64url"), want.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: MAXMEM });
  return got.length === want.length && timingSafeEqual(got, want);
}

export const SESSION_COOKIE = "cfo_session";

export interface AuthConfig {
  passwordHash: string;
  secret: Buffer;
  /** Duração da sessão, em dias. */
  days: number;
}

export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig | null {
  const passwordHash = env.CFO_PASSWORD_HASH?.trim();
  if (!passwordHash) return null;
  if (!passwordHash.startsWith("scrypt:")) throw new Error("CFO_PASSWORD_HASH inválido. Gere com: npm run password");
  const secret = env.CFO_SESSION_SECRET?.trim();
  if (!secret || secret.length < 32) throw new Error("CFO_SESSION_SECRET precisa de pelo menos 32 caracteres aleatórios (openssl rand -hex 32).");
  const days = Number(env.CFO_SESSION_DAYS ?? 30);
  return { passwordHash, secret: Buffer.from(secret), days: Number.isFinite(days) && days > 0 ? days : 30 };
}

const sign = (secret: Buffer, payload: string) => createHmac("sha256", secret).update(payload).digest("base64url");

export function issueSession(cfg: AuthConfig, now = Date.now()): { value: string; maxAge: number } {
  const maxAge = Math.round(cfg.days * 86_400);
  const payload = `${now + maxAge * 1000}.${randomBytes(9).toString("base64url")}`;
  return { value: `${payload}.${sign(cfg.secret, payload)}`, maxAge };
}

export function validSession(cfg: AuthConfig, value: string | undefined, now = Date.now()): boolean {
  if (!value) return false;
  const i = value.lastIndexOf(".");
  if (i < 0) return false;
  const payload = value.slice(0, i);
  const mac = Buffer.from(value.slice(i + 1));
  const want = Buffer.from(sign(cfg.secret, payload));
  if (mac.length !== want.length || !timingSafeEqual(mac, want)) return false;
  return Number(payload.split(".")[0]) > now;
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

export function sessionCookie(value: string, maxAge: number, secure: boolean): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export const clearCookie = (secure: boolean) => `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`;

/** Bloqueio por IP depois de muitas senhas erradas. */
export function createLoginLimiter(maxFails = 5, windowMs = 15 * 60_000) {
  const fails = new Map<string, number[]>();
  const recent = (ip: string, now: number) => (fails.get(ip) ?? []).filter((t) => now - t < windowMs);
  return {
    blocked(ip: string, now = Date.now()) {
      return recent(ip, now).length >= maxFails;
    },
    fail(ip: string, now = Date.now()) {
      fails.set(ip, [...recent(ip, now), now]);
      if (fails.size > 10_000) fails.clear();
    },
    reset(ip: string) {
      fails.delete(ip);
    },
  };
}

/** Página de login sem JavaScript de terceiros e sem depender do bundle do app. */
export function loginPage(error?: string): string {
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Entrar · CFO pessoal</title>
<style>
:root{color-scheme:light dark;--bg:light-dark(#e8eef8,#060810);--ink:light-dark(#1d1d1f,#f4f4f5);--muted:light-dark(#6e6e73,#9d9da6);--accent:light-dark(#2563eb,#6aa3ff);--card:light-dark(rgb(255 255 255/.7),rgb(30 30 38/.6));--line:light-dark(rgb(255 255 255/.85),rgb(255 255 255/.1));--bad:light-dark(#dc2626,#ff7a70)}
*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;font:15px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--ink);background:radial-gradient(40rem 30rem at 10% 0%,light-dark(rgb(64 186 255/.5),rgb(14 116 200/.4)),transparent 70%),radial-gradient(36rem 30rem at 100% 100%,light-dark(rgb(98 120 255/.4),rgb(70 60 210/.35)),transparent 70%),var(--bg)}
form{width:min(360px,calc(100vw - 32px));padding:28px;border-radius:24px;background:var(--card);border:1px solid var(--line);backdrop-filter:blur(24px) saturate(180%);-webkit-backdrop-filter:blur(24px) saturate(180%);display:flex;flex-direction:column;gap:14px;box-shadow:0 20px 60px -20px rgb(0 0 0/.4)}
h1{margin:0;font-size:22px;letter-spacing:-.02em}p{margin:0;color:var(--muted);font-size:14px}
input{font:inherit;font-size:16px;color:var(--ink);background:light-dark(#fff,rgb(255 255 255/.06));border:1px solid light-dark(rgb(15 23 42/.12),rgb(255 255 255/.12));border-radius:14px;padding:12px 14px}
button{font:inherit;font-weight:600;border:0;border-radius:14px;padding:12px;background:var(--accent);color:#fff;cursor:pointer}
.err{color:var(--bad)}
</style></head><body>
<form method="post" action="/login">
<h1>CFO pessoal</h1><p>Digite a senha para ver seus números.</p>
${error ? `<p class="err" role="alert">${error.replace(/[<>&"]/g, "")}</p>` : ""}
<input type="password" name="password" autocomplete="current-password" required autofocus aria-label="Senha">
<button type="submit">Entrar</button>
</form></body></html>`;
}
