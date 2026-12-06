import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type { Dashboard } from "../../src/demo/pipeline";

interface Msg {
  role: "user" | "assistant";
  content: string;
}
type Status = { enabled: false } | { enabled: true; provider: string; model: string } | null;

const KEY = "cfo.chat";
const SUGGESTIONS = [
  "Onde meu gasto mais cresceu nos últimos 3 meses?",
  "Quais lugares concentram a maior parte do que gastei este ano?",
  "Como está a alocação da minha carteira? O que está concentrado demais?",
  "Minha renda fixa rende quanto comparada ao CDI atual, já descontando o IR?",
  "O que vence nos próximos meses e o que faço com esse dinheiro?",
  "Minha reserva de emergência está adequada para o meu gasto mensal?",
  "Quanto preciso investir por mês para chegar nas minhas metas?",
];

function loadChat(): Msg[] {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as Msg[];
  } catch {
    return [];
  }
}

/**
 * Conversa com o assistente. O servidor junta a pergunta a um resumo dos seus números e manda ao
 * provedor configurado no .env. A conversa fica só nesta aba (sessionStorage) e some ao fechar.
 */
export function Assistant({ d, live }: { d: Dashboard; live: boolean }) {
  const [status, setStatus] = useState<Status>(null);
  const [msgs, setMsgs] = useState<Msg[]>(loadChat);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [context, setContext] = useState<string | null>(null);
  const [activity, setActivity] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!live) return;
    fetch("./api/ai/status")
      .then((r) => r.json())
      .then(setStatus)
      .catch(() => setStatus({ enabled: false }));
  }, [live]);
  useEffect(() => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(msgs.slice(-40)));
    } catch {
      /* sem armazenamento: a conversa vale até recarregar */
    }
  }, [msgs]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end", behavior: busy ? "auto" : "smooth" });
  }, [msgs, busy]);

  const ask = async (text: string) => {
    const q = text.trim();
    if (!q || busy) return;
    const history: Msg[] = [...msgs, { role: "user", content: q }];
    setMsgs([...history, { role: "assistant", content: "" }]);
    setInput("");
    setBusy(true);
    setError(null);
    const ctrl = new AbortController();
    abort.current = ctrl;
    try {
      const res = await fetch("./api/ai/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: history }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error ?? `HTTP ${res.status}`);
      }
      // NDJSON: {"t":"text"} vai para a resposta; {"t":"status"} mostra o que ele está consultando.
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let acc = "";
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          const ev = JSON.parse(line) as { t: "text" | "status" | "error"; v: string };
          if (ev.t === "text") {
            acc += ev.v;
            setActivity(null);
            setMsgs([...history, { role: "assistant", content: acc }]);
          } else if (ev.t === "status") setActivity(ev.v);
          else throw new Error(ev.v);
        }
      }
      if (!acc.trim()) throw new Error("O provedor não devolveu texto.");
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        setError((e as Error).message);
        setMsgs((m) => (m.at(-1)?.role === "assistant" && !m.at(-1)!.content ? m.slice(0, -2) : m));
        setInput(q);
      }
    } finally {
      setBusy(false);
      setActivity(null);
      abort.current = null;
    }
  };

  const showContext = async () => {
    if (context !== null) return setContext(null);
    const r = await fetch("./api/ai/context").catch(() => null);
    setContext(r?.ok ? ((await r.json()) as { text: string }).text : "Não foi possível carregar.");
  };

  if (!live)
    return (
      <div className="page">
        <header className="page-head">
          <h1>Assistente</h1>
          <p className="lead">
            O assistente precisa do servidor, que guarda a chave do provedor de IA. Na versão do GitHub Pages ele fica desligado; rode npm run start no seu
            computador para usar.
          </p>
        </header>
      </div>
    );

  return (
    <div className="page chat-page">
      <header className="page-head chat-head">
        <div>
          <h1>Assistente</h1>
          <p className="support">
            {status === null
              ? "Conectando…"
              : status.enabled
                ? `Responde com base nos seus números de ${d.data.today.split("-").reverse().join("/")}. Modelo ${status.model}, via ${status.provider}.`
                : "Desligado neste servidor."}
          </p>
        </div>
        <div className="chat-actions">
          {status?.enabled && (
            <button className="btn-quiet" onClick={showContext} aria-expanded={context !== null}>
              {context !== null ? "Esconder" : "O que ele vê"}
            </button>
          )}
          {msgs.length > 0 && (
            <button className="btn-quiet" onClick={() => (abort.current?.abort(), setMsgs([]), setError(null))}>
              Nova conversa
            </button>
          )}
        </div>
      </header>

      {context !== null && (
        <article className="card ctx">
          <p className="support">
            Este resumo vai junto com cada pergunta. Quando precisa de detalhe, o assistente consulta seus lançamentos (data, nome do lugar, valor, categoria,
            conta e etiquetas) e o resultado vai para o provedor de IA. Não saem CPF, número de conta nem a descrição bruta do extrato.
          </p>
          <pre>{context}</pre>
        </article>
      )}

      {status && !status.enabled && (
        <article className="card">
          <h2>Como ligar</h2>
          <p className="support">
            No .env do servidor, coloque AI_API_KEY com a chave do Ollama (ollama.com, Settings, Keys). Para um Ollama rodando na própria VM, use
            AI_BASE_URL e AI_MODEL. O passo a passo está em deploy/README.md.
          </p>
        </article>
      )}

      {status?.enabled && (
        <>
          <div className="chat" aria-live="polite">
            {msgs.length === 0 && (
              <div className="chat-empty">
                <p className="support">Pergunte sobre sua carteira, metas ou gastos. Algumas ideias:</p>
                <ul className="suggest">
                  {SUGGESTIONS.map((s) => (
                    <li key={s}>
                      <button onClick={() => ask(s)}>{s}</button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {msgs.map((m, i) => (
              <div key={i} className={`bubble ${m.role}`}>
                {m.role === "assistant" ? (
                  m.content ? (
                    <Markdown text={m.content} />
                  ) : activity && i === msgs.length - 1 ? (
                    <span className="tool-status">{activity}…</span>
                  ) : (
                    <span className="typing" aria-label="Escrevendo" />
                  )
                ) : (
                  m.content
                )}
              </div>
            ))}
            {error && (
              <p className="connect-msg" role="alert">
                {error}
              </p>
            )}
            <div ref={end} />
          </div>
          <form
            className="composer"
            onSubmit={(e) => {
              e.preventDefault();
              ask(input);
            }}
          >
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  ask(input);
                }
              }}
              placeholder="Pergunte sobre gastos, metas ou investimentos"
              rows={1}
              maxLength={4000}
              aria-label="Pergunta"
            />
            {busy ? (
              <button type="button" className="btn-quiet" onClick={() => abort.current?.abort()}>
                Parar
              </button>
            ) : (
              <button type="submit" className="btn-primary" disabled={!input.trim()}>
                Enviar
              </button>
            )}
          </form>
          <p className="support fine">
            Respostas geradas por IA a partir dos seus números. Podem errar; confira antes de decidir. Não é recomendação de investimento.
          </p>
        </>
      )}
    </div>
  );
}

/* ---------- Markdown mínimo, montado em elementos React (nada de innerHTML) ---------- */

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith("**")) out.push(<strong key={m.index}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith("`")) out.push(<code key={m.index}>{t.slice(1, -1)}</code>);
    else out.push(<em key={m.index}>{t.slice(1, -1)}</em>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      blocks.push(<h3 key={i}>{inline(h[2]!)}</h3>);
      i++;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1]!)) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!)) rows.push(cells(lines[i++]!));
      blocks.push(
        <div className="md-table" key={i}>
          <table>
            <thead>
              <tr>
                {head.map((c, k) => (
                  <th key={k}>{inline(c)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, k) => (
                <tr key={k}>
                  {r.map((c, j) => (
                    <td key={j}>{inline(c)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^\s*([-*•]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*•]|\d+[.)])\s+/.test(lines[i]!)) items.push(lines[i++]!.replace(/^\s*([-*•]|\d+[.)])\s+/, ""));
      const List = ordered ? "ol" : "ul";
      blocks.push(
        <List key={i}>
          {items.map((t, k) => (
            <li key={k}>{inline(t)}</li>
          ))}
        </List>,
      );
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,4}\s|\s*([-*•]|\d+[.)])\s+|\s*\|)/.test(lines[i]!)) para.push(lines[i++]!);
    if (!para.length) para.push(lines[i++]!);
    blocks.push(
      <p key={i}>
        {para.map((p, k) => (
          <Fragment key={k}>
            {k > 0 && <br />}
            {inline(p)}
          </Fragment>
        ))}
      </p>,
    );
  }
  return <div className="md">{blocks}</div>;
}
