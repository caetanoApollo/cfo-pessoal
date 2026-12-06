import { useEffect, useRef, useState } from "react";

export type LiveState =
  | { kind: "off" }
  | { kind: "idle" }
  | { kind: "syncing" }
  | { kind: "error"; message: string };

export interface LiveNotice {
  id: number;
  text: string;
}

type LedgerEvent = { reason: string; inserted: number; updated: number; removed: number; ok: boolean; problem?: string };

function describe(e: LedgerEvent): string | null {
  if (e.reason === "reclassificação" || e.reason === "gasto pontual" || e.reason === "categoria") return null;
  const parts: string[] = [];
  if (e.inserted) parts.push(e.inserted === 1 ? "1 transação nova" : `${e.inserted} transações novas`);
  if (e.updated) parts.push(e.updated === 1 ? "1 atualizada" : `${e.updated} atualizadas`);
  if (e.removed) parts.push(e.removed === 1 ? "1 removida no banco" : `${e.removed} removidas no banco`);
  const done = parts.length ? `Dados atualizados: ${parts.join(", ")}.` : "Nada novo no banco.";
  if (!e.ok) return `${parts.length ? done + " " : ""}Um banco não foi lido${e.problem ? `: ${e.problem}` : ""}. Os números são da última leitura que deu certo.`;
  return parts.length ? done : "Dados conferidos: nada novo no banco.";
}

/**
 * Escuta /api/events e recarrega os números quando o ledger muda, seja por sincronização
 * (automática, webhook ou botão) ou por uma edição feita em outra aba ou no celular.
 */
export function useLive(enabled: boolean, reload: () => Promise<void>) {
  const [state, setState] = useState<LiveState>(enabled ? { kind: "idle" } : { kind: "off" });
  const [notice, setNotice] = useState<LiveNotice | null>(null);
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const manual = useRef(false);

  useEffect(() => {
    if (!enabled || typeof EventSource === "undefined") return;
    const es = new EventSource("./api/events");
    es.addEventListener("sync-start", () => setState({ kind: "syncing" }));
    es.addEventListener("ledger", (m) => {
      const e = JSON.parse((m as MessageEvent).data) as LedgerEvent;
      setState({ kind: "idle" });
      void reloadRef.current();
      const text = describe(e);
      // Busca automática sem nada novo não precisa de aviso; quem apertou o botão quer resposta.
      const quiet = !manual.current && e.inserted + e.updated + e.removed === 0 && e.ok;
      manual.current = false;
      if (text && !quiet) setNotice({ id: Date.now(), text });
    });
    es.addEventListener("sync-error", (m) => {
      const e = JSON.parse((m as MessageEvent).data) as { message: string };
      manual.current = false;
      setState({ kind: "error", message: e.message });
      setNotice({ id: Date.now(), text: `A atualização falhou: ${e.message}` });
    });
    return () => es.close();
  }, [enabled]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  async function syncNow() {
    if (state.kind === "syncing") return;
    manual.current = true;
    setState({ kind: "syncing" });
    try {
      const res = await fetch("./api/sync", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
    } catch (e) {
      manual.current = false;
      setState({ kind: "error", message: (e as Error).message });
      setNotice({ id: Date.now(), text: `A atualização falhou: ${(e as Error).message}` });
    }
  }

  return { state, notice, dismiss: () => setNotice(null), syncNow };
}
