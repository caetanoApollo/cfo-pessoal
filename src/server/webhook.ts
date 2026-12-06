/**
 * Webhooks da Pluggy, seguindo docs.pluggy.ai/en/docs/developer-tools/webhook-security:
 * assinatura HMAC no corpo cru com tolerância de 5 minutos, clientId conferido, eventId
 * deduplicado e o item relido na API antes de agir. O payload é só um aviso.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { PluggyItem } from "../ingest/pluggy.js";
import { isItemId } from "../ingest/items.js";

export const SIGNATURE_TOLERANCE_S = 5 * 60;

/** Confere X-Pluggy-Signature ("t=<unix>,v1=<hex>") contra cada segredo aceito. */
export function verifyPluggySignature(rawBody: Buffer, header: string | undefined, secrets: string[], nowS = Math.floor(Date.now() / 1000)): boolean {
  const parts = new Map(
    String(header ?? "")
      .split(",")
      .map((p) => {
        const i = p.indexOf("=");
        return [p.slice(0, i).trim(), p.slice(i + 1).trim()] as const;
      }),
  );
  const t = parts.get("t");
  const received = parts.get("v1");
  if (!t || !received || !/^[0-9]{1,12}$/.test(t) || !/^[0-9a-f]{64}$/.test(received)) return false;
  if (Math.abs(nowS - Number(t)) > SIGNATURE_TOLERANCE_S) return false;
  const got = Buffer.from(received, "utf8");
  return secrets.some((secret) => {
    const expected = Buffer.from(createHmac("sha256", secret).update(`${t}.`).update(rawBody).digest("hex"), "utf8");
    return expected.length === got.length && timingSafeEqual(expected, got);
  });
}

export interface WebhookDeps {
  clientId: string;
  secrets: string[];
  /** Lê o item com a chave da própria aplicação. Falha se o item não for desta aplicação. */
  fetchItem: (itemId: string) => Promise<PluggyItem>;
  addItem: (itemId: string) => Promise<void>;
  removeItem: (itemId: string) => Promise<void>;
  scheduleSync: (reason: string) => void;
  log: (msg: string) => void;
}

export interface WebhookResult {
  status: number;
  /** Trabalho que roda depois da resposta: a Pluggy espera 2xx em até 10 segundos. */
  after?: () => Promise<void>;
}

/**
 * Status escolhidos pela regra de reenvio da Pluggy: 401 nunca é reenviado (pedido que não é dela),
 * 2xx encerra. Evento desconhecido ou incompleto recebe 2xx sem ação.
 */
export function createWebhookHandler(deps: WebhookDeps, seenLimit = 1000) {
  const seen = new Set<string>();
  const remember = (id: string) => {
    seen.add(id);
    if (seen.size > seenLimit) seen.delete(seen.values().next().value as string);
  };

  return function handle(rawBody: Buffer, signature: string | undefined, nowS?: number): WebhookResult {
    if (!verifyPluggySignature(rawBody, signature, deps.secrets, nowS)) return { status: 401 };
    let event: { event?: unknown; eventId?: unknown; itemId?: unknown; clientId?: unknown };
    try {
      event = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return { status: 200 };
    }
    if (typeof event.eventId !== "string" || typeof event.event !== "string") return { status: 200 };
    if (event.clientId !== deps.clientId) {
      deps.log(`webhook ${event.eventId} ignorado: clientId de outra aplicação`);
      return { status: 200 };
    }
    if (seen.has(event.eventId)) return { status: 200 };
    remember(event.eventId);
    const name = event.event;
    const itemId = event.itemId;
    if (!isItemId(itemId)) return { status: 200 };
    // transactions/created|updated|deleted: o item já é conhecido; basta ler de novo.
    if (name.startsWith("transactions/")) {
      return { status: 200, after: async () => deps.scheduleSync(`${name} ${itemId}`) };
    }
    if (!name.startsWith("item/")) return { status: 200 };

    return {
      status: 200,
      after: async () => {
        if (name === "item/deleted") {
          await deps.removeItem(itemId);
          deps.log(`item ${itemId} apagado na Pluggy: saiu da lista; o histórico fica`);
          return;
        }
        if (name !== "item/created" && name !== "item/updated" && name !== "item/error") return;
        const item = await deps.fetchItem(itemId);
        await deps.addItem(item.id);
        deps.scheduleSync(`${name} ${item.id} (${item.status}${item.error ? ` ${item.error.code}` : ""})`);
      },
    };
  };
}

/** Uma sincronização por vez; pedidos durante uma execução viram uma única execução seguinte. */
export function createSyncScheduler(run: () => Promise<void>, log: (msg: string) => void) {
  let running: Promise<void> | null = null;
  let again = false;
  const loop = async () => {
    do {
      again = false;
      try {
        await run();
      } catch (e) {
        log(`sincronização falhou: ${(e as Error).message}`);
      }
    } while (again);
    running = null;
  };
  return {
    schedule(reason: string) {
      log(`sincronização pedida: ${reason}`);
      if (running) again = true;
      else running = loop();
    },
    /** Roda algo que escreve no ledger sem cruzar com uma sincronização em andamento. */
    async exclusive<T>(fn: () => Promise<T>): Promise<T> {
      while (running) await running;
      return fn();
    },
    /** Para quem precisa esperar o fim (a tela, depois do Pluggy Connect). */
    async now(): Promise<void> {
      if (running) {
        again = true;
        await running;
        return;
      }
      running = loop();
      await running;
    },
  };
}
