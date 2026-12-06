import { post as vaultPost, vaultMode } from "./vault";
import { useState } from "react";

/** POST para o servidor (local ou na VM), ou para o cofre no modo GitHub Pages. Lança erro com a mensagem do servidor quando a resposta não é 2xx. */
export async function postJSON<T = unknown>(path: string, payload: unknown): Promise<T> {
  // GitHub Pages: a edição roda no banco desta página e é gravada no repositório.
  if (vaultMode) return (await vaultPost(path.replace(/^\.\//, "/"), payload)) as T;
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body as T;
}

/** Centavos para o campo de texto: 123456n vira "1.234,56". */
export const toInput = (v: bigint) => (Number(v) / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Estado comum de um formulário que grava: ocupado, erro e a função que envia e recarrega. */
export function useSave(reload: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (path: string, payload: unknown): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await postJSON(path, payload);
      await reload();
      return true;
    } catch (e) {
      setError(`Não foi salvo: ${(e as Error).message}`);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, save };
}
