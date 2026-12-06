import { lazy, Suspense, useState } from "react";

/** Conector MeuPluggy na Pluggy (GET /connectors?name=MeuPluggy). Uso pessoal só lê por ele. */
export const MEU_PLUGGY_CONNECTOR_ID = 200;

// O widget só carrega quando você abre a conexão; a prévia e o uso diário não pagam esse peso.
const PluggyConnect = lazy(() => import("react-pluggy-connect").then((m) => ({ default: m.PluggyConnect })));

type State =
  | { kind: "idle" }
  | { kind: "token" }
  | { kind: "open"; token: string }
  | { kind: "saving" }
  | { kind: "error"; message: string };

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

/**
 * Abre o Pluggy Connect já no MeuPluggy. O Connect Token é pedido na hora do clique (vale 30
 * minutos), e o item devolvido vai para o servidor local, que o relê na API, guarda e sincroniza.
 */
export function ConnectBank({ onConnected, label = "Conectar pelo MeuPluggy" }: { onConnected: () => void; label?: string }) {
  const [state, setState] = useState<State>({ kind: "idle" });

  const open = async () => {
    setState({ kind: "token" });
    try {
      const { accessToken } = await post<{ accessToken: string }>("./api/connect-token", {});
      setState({ kind: "open", token: accessToken });
    } catch (e) {
      setState({ kind: "error", message: `Não foi possível abrir a conexão: ${(e as Error).message}` });
    }
  };

  const saveItem = async (itemId: string) => {
    setState({ kind: "saving" });
    try {
      await post("./api/items", { itemId });
      onConnected();
    } catch (e) {
      setState({ kind: "error", message: `Conectou, mas o servidor não guardou o item: ${(e as Error).message}` });
    }
  };

  return (
    <div className="connect">
      <button className="ghost" onClick={open} disabled={state.kind === "token" || state.kind === "open" || state.kind === "saving"}>
        {state.kind === "token" ? "Abrindo…" : state.kind === "saving" ? "Sincronizando…" : label}
      </button>
      {state.kind === "error" && <p className="connect-msg">{state.message}</p>}
      {state.kind === "open" && (
        <Suspense fallback={null}>
          <PluggyConnect
            connectToken={state.token}
            connectorIds={[MEU_PLUGGY_CONNECTOR_ID]}
            selectedConnectorId={MEU_PLUGGY_CONNECTOR_ID}
            includeSandbox={false}
            language="pt"
            onSuccess={({ item }) => void saveItem(item.id)}
            onError={(err) => setState({ kind: "error", message: `A Pluggy recusou a conexão: ${err.message}${err.code ? ` (${err.code})` : ""}` })}
            onLoadError={(err) => setState({ kind: "error", message: `O widget da Pluggy não carregou: ${err.message}` })}
            onClose={() => setState((s) => (s.kind === "open" ? { kind: "idle" } : s))}
          />
        </Suspense>
      )}
    </div>
  );
}
