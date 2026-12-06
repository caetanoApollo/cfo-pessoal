/**
 * Avisos do servidor para as telas abertas, por Server-Sent Events: quando uma sincronização
 * começa, termina ou uma reclassificação muda o ledger, a tela recarrega sozinha.
 * O evento só diz que algo mudou; os dados continuam vindo de GET /api/ledger.
 */
import type { ServerResponse } from "node:http";

export type LiveEvent =
  | { type: "sync-start"; reason: string }
  | { type: "ledger"; reason: string; inserted: number; updated: number; removed: number; ok: boolean; problem?: string }
  | { type: "sync-error"; message: string };

export function createEventHub(heartbeatMs = 25_000) {
  const clients = new Set<ServerResponse>();
  let last: LiveEvent | null = null;
  const timer = setInterval(() => {
    for (const c of clients) c.write(": ping\n\n");
  }, heartbeatMs);
  timer.unref?.();

  return {
    get size() {
      return clients.size;
    },
    attach(res: ServerResponse) {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      res.write("retry: 5000\n\n");
      clients.add(res);
      res.on("close", () => clients.delete(res));
    },
    publish(e: LiveEvent) {
      last = e;
      const frame = `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
      for (const c of clients) c.write(frame);
    },
    get last() {
      return last;
    },
    close() {
      clearInterval(timer);
      for (const c of clients) c.end();
      clients.clear();
    },
  };
}
