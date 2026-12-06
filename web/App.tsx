import { useEffect, useRef, useState } from "react";
import { buildDemoData } from "../src/demo/dataset";
import { buildDashboard, type Dashboard, type LedgerData } from "../src/demo/pipeline";
import { fromWire } from "../src/data/wire";
import { PrivacyProvider, usePrivacy } from "./privacy";
import { syncLabel } from "./format";
import { Home } from "./screens/Home";
import { Transactions } from "./screens/Transactions";
import { Analysis } from "./screens/Analysis";
import { Plan } from "./screens/Plan";
import { Health } from "./screens/Health";
import { MonthClose } from "./screens/MonthClose";
import { Review } from "./screens/Review";
import { Worth } from "./screens/Worth";
import { Investments } from "./screens/Investments";
import { Assistant } from "./screens/Assistant";
import { ConnectBank } from "./components/ConnectBank";
import { useLive } from "./live";
import { humanize, needsAction } from "./text";
import { THEME_LABEL, useTheme } from "./theme";
import { lockDue, watchLock } from "./lock";
import { badgeCount } from "../src/notify/plan";
import { autoUnlock, isOpen, lock as vaultLock, ledger as vaultLedger, refresh as vaultFetch, syncNow as vaultSync, vaultMode, lookupNames } from "./vault";
import { PullIndicator, usePullToRefresh } from "./pullToRefresh";
import { applyBuild, newerBuild } from "./update";
import { Unlock, VaultPanel } from "./components/VaultUI";
import { NotifyPanel } from "./components/NotifyPanel";

const BELL_ICON = "M6 16.5 V11 A6 6 0 0 1 18 11 V16.5 L19.5 18 H4.5 Z M10 20.5 A2 2 0 0 0 14 20.5";
const MORE_ICON = "M5 12 H5.01 M12 12 H12.01 M19 12 H19.01";
const AI_ICON = "M12 3.5 L13.6 8.4 L18.5 10 L13.6 11.6 L12 16.5 L10.4 11.6 L5.5 10 L10.4 8.4 Z M18.5 15 L19.2 17 L21 17.6 L19.2 18.3 L18.5 20.2 L17.8 18.3 L16 17.6 L17.8 17 Z";

export type Route = "inicio" | "transacoes" | "analise" | "planejar" | "investimentos" | "patrimonio" | "assistente" | "saude" | "fechamento" | "revisao";
/** phone: false tira o item da barra de baixo no celular (o assistente vira botão no topo). */
/** phone: false = no celular fica no painel Mais, não na barra de baixo. */
const ROUTES: { id: Route; label: string; short?: string; icon: string; phone?: false; hint?: string }[] = [
  { id: "inicio", label: "Início", icon: "M4 10.5 L12 4 L20 10.5 V20 H14.5 V14.5 H9.5 V20 H4 Z" },
  { id: "transacoes", label: "Transações", icon: "M9 7 H20 M9 12 H20 M9 17 H20 M4.5 7 H5 M4.5 12 H5 M4.5 17 H5" },
  { id: "analise", label: "Análise", icon: "M12 3.5 A8.5 8.5 0 1 0 20.5 12 H12 Z M15 3.8 A8.5 8.5 0 0 1 20.2 9 H15 Z" },
  { id: "planejar", label: "Planejar", icon: "M4.5 6 H19.5 V20 H4.5 Z M4.5 10 H19.5 M8.5 3.5 V7.5 M15.5 3.5 V7.5" },
  { id: "investimentos", label: "Investimentos", short: "Carteira", icon: "M4 20 V13 M9.3 20 V9 M14.7 20 V11.5 M20 20 V5 M3 20 H21", phone: false, hint: "Aplicações, classes e vencimentos" },
  { id: "patrimonio", label: "Patrimônio", icon: "M4 19 L9.5 13 L13 16 L20 8 M15.5 8 H20 V12.5", phone: false, hint: "Evolução e mês a mês" },
  { id: "assistente", label: "Assistente", icon: AI_ICON, phone: false, hint: "Perguntas sobre seus gastos" },
  { id: "revisao", label: "Revisão da semana", short: "Revisão", icon: "M5 12.5 L9.5 17 L19 7.5", phone: false, hint: "O que pede decisão e a semana em 2 minutos" },
  { id: "fechamento", label: "Fechamento do mês", short: "Fechamento", icon: "M5 4.5 H19 V20 H5 Z M8.5 9 H15.5 M8.5 12.5 H15.5 M8.5 16 H12.5", phone: false, hint: "Resumo do último mês fechado" },
  { id: "saude", label: "Saúde dos dados", short: "Saúde", icon: "M3 12 H7.5 L10 6 L14 18 L16.5 12 H21", phone: false, hint: "Bancos, syncs e o que revisar" },
];

function readRoute(): Route {
  const h = location.hash.replace("#", "").split("?")[0]!;
  if (h === "revisar" || h === "contas") return "transacoes";
  return (ROUTES.find((r) => r.id === h)?.id ?? "inicio") as Route;
}

export function App() {
  return (
    <PrivacyProvider>
      <Shell />
    </PrivacyProvider>
  );
}

type Source =
  | { kind: "loading" }
  | { kind: "ready"; d: Dashboard; demo: boolean; warnings: string[]; snapshot?: boolean; vault?: boolean }
  | { kind: "locked" }
  | { kind: "error"; message: string }
  | { kind: "empty" };

/** Dados reais quando o servidor local responde; senão, a demonstração. */
async function loadSource(): Promise<Source> {
  if (vaultMode) return loadVault();
  // Servidor local primeiro; depois uma cópia fixa publicada junto (snapshot.json); por fim a demo.
  for (const path of ["./api/ledger", "./snapshot.json"]) {
    const r = await loadFrom(path);
    if (r) return r;
  }
  return { kind: "ready", d: buildDashboard(buildDemoData()), demo: true, warnings: [] };
}

/** Modo GitHub Pages: dados do cofre criptografado, abertos nesta página. */
async function loadVault(): Promise<Source> {
  try {
    // Trancado por tempo: não abre com a chave guardada, pede Face ID ou a frase.
    if (!isOpen() && (lockDue() || !(await autoUnlock()))) return { kind: "locked" };
    const data = await vaultLedger();
    if (data.txs.length === 0) return { kind: "empty" };
    return { kind: "ready", d: buildDashboard(data), demo: false, warnings: data.warnings, vault: true };
  } catch (e) {
    return { kind: "error", message: `Não foi possível abrir os dados: ${(e as Error).message}` };
  }
}

async function loadFrom(path: string): Promise<Source | null> {
  try {
    const res = await fetch(path, { cache: "no-store" });
    // Servidor na internet com senha e sessão vencida: volta para o login.
    if (res.status === 401 && path === "./api/ledger") {
      location.href = "/login";
      return new Promise<never>(() => {});
    }
    if (res.ok && res.headers.get("content-type")?.includes("json")) {
      const data = fromWire<LedgerData>(await res.text());
      if (data.txs.length === 0) return { kind: "empty" };
      try {
        return { kind: "ready", d: buildDashboard(data), demo: false, warnings: data.warnings, snapshot: path !== "./api/ledger" };
      } catch (e) {
        return { kind: "error", message: `Não foi possível calcular com os dados atuais: ${(e as Error).message}` };
      }
    }
  } catch {
    /* sem essa fonte: tenta a próxima */
  }
  return null;
}

/** Número no ícone do app instalado (iOS 16.4+ com notificações permitidas, Chrome, Edge). */
function useAppBadge(d: Dashboard | null) {
  useEffect(() => {
    if (!d || !("setAppBadge" in navigator)) return;
    const n = badgeCount(d);
    (n > 0 ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
  }, [d]);
}

function Shell() {
  const [src, setSrc] = useState<Source>({ kind: "loading" });
  useAppBadge(src.kind === "ready" && !src.demo ? src.d : null);
  useEffect(() => {
    loadSource().then(setSrc);
  }, []);
  useEffect(() => {
    if (!vaultMode) return;
    return watchLock(() => {
      if (!isOpen()) return;
      vaultLock();
      setSrc({ kind: "locked" });
    });
  }, []);
  // Recarrega os dados sem perder a tela e os filtros abertos (depois de reclassificar).
  const reload = async () => setSrc(await loadSource());
  if (src.kind === "loading") return <Skeleton />;
  if (src.kind === "error") return <p className="state">{src.message}</p>;
  if (src.kind === "locked") return <Unlock onOpen={reload} />;
  if (src.kind === "empty" && vaultMode) return <p className="state">O cofre está aberto, mas ainda não tem transações. Rode o sync no GitHub Actions.</p>;
  if (src.kind === "empty")
    return (
      <div className="state">
        <p>O banco local está vazio. Conecte seus bancos pelo MeuPluggy ou rode npm run sync.</p>
        <ConnectBank onConnected={() => location.reload()} />
      </div>
    );
  return <Ready d={src.d} demo={src.demo} warnings={src.warnings} snapshot={!!src.snapshot} vault={!!src.vault} reload={reload} />;
}

function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

const THEME_ICON = {
  system: "M12 3.5 A8.5 8.5 0 1 0 12 20.5 Z M12 3.5 A8.5 8.5 0 0 1 12 20.5",
  light:
    "M12 8 A4 4 0 1 0 12 16 A4 4 0 1 0 12 8 M12 2.5 V4.5 M12 19.5 V21.5 M2.5 12 H4.5 M19.5 12 H21.5 M5.3 5.3 L6.7 6.7 M17.3 17.3 L18.7 18.7 M5.3 18.7 L6.7 17.3 M17.3 6.7 L18.7 5.3",
  dark: "M20 14.5 A8.5 8.5 0 1 1 9.5 4 A6.5 6.5 0 0 0 20 14.5 Z",
};

function Ready({
  d,
  demo,
  warnings,
  snapshot,
  vault,
  reload,
}: {
  d: Dashboard;
  demo: boolean;
  warnings: string[];
  snapshot: boolean;
  vault: boolean;
  reload: () => Promise<void>;
}) {
  const [route, setRoute] = useState<Route>(readRoute);
  const { hidden, toggle } = usePrivacy();
  const { theme, cycle } = useTheme();
  const isLive = !demo && !snapshot && !vault;
  const live = useLive(isLive, reload);
  // Edição: com o servidor ou, no GitHub Pages, gravando no repositório.
  const canEdit = isLive || vault;
  const [panel, setPanel] = useState(false);
  const [more, setMore] = useState(false);
  const [notify, setNotify] = useState(false);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultNote, setVaultNote] = useState<{ id: number; text: string } | null>(null);
  const vaultRefresh = async () => {
    setVaultBusy(true);
    try {
      const r = await vaultSync(() => setVaultNote({ id: Date.now(), text: "Sync pedido ao GitHub Actions. Leva de 1 a 3 minutos." }));
      if (r === "updated") await reload();
      setVaultNote({ id: Date.now(), text: r === "updated" ? "Dados atualizados." : "O sync ainda não terminou. Os dados aparecem na próxima abertura." });
    } catch (e) {
      setVaultNote({ id: Date.now(), text: (e as Error).message });
    } finally {
      setVaultBusy(false);
    }
  };
  // Nomes de loja pelo CNPJ: o servidor do GitHub é recusado pela BrasilAPI, então o aparelho busca
  // uma vez por abertura, em segundo plano.
  const namesTried = useRef(false);
  useEffect(() => {
    if (!vault || namesTried.current) return;
    const t = setTimeout(() => {
      namesTried.current = true;
      lookupNames()
        .then((n) => (n > 0 ? reload() : undefined))
        .catch(() => undefined);
    }, 3000);
    return () => clearTimeout(t);
  }, [vault, reload]);
  // Puxar para baixo: no Pages busca a versão mais nova do cofre (o sync do Actions roda a cada hora);
  // com o servidor, pede um sync ao banco.
  const ptr = usePullToRefresh(async () => {
    // Versão nova publicada: recarrega o app inteiro; os dados vêm junto ao abrir.
    const build = await newerBuild();
    if (build) {
      setVaultNote({ id: Date.now(), text: "Versão nova do app, recarregando." });
      await applyBuild(build);
      return new Promise<void>(() => undefined);
    }
    if (vault) {
      try {
        const changed = await vaultFetch();
        if (changed) await reload();
        setVaultNote({ id: Date.now(), text: changed ? "Dados atualizados." : "Já está com os dados mais novos." });
      } catch (e) {
        setVaultNote({ id: Date.now(), text: (e as Error).message });
      }
    } else if (isLive) await live.syncNow();
    else await reload();
  });
  const [notesOpen, setNotesOpen] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => {
    if (!isLive) return;
    fetch("./api/session")
      .then((r) => (r.ok ? r.json() : { auth: false }))
      .then((b: { auth?: boolean }) => setSignedIn(!!b.auth))
      .catch(() => undefined);
  }, [isLive]);
  const action = warnings.filter(needsAction).map(humanize);
  const notes = warnings.filter((w) => !needsAction(w)).map(humanize);

  useEffect(() => {
    const on = () => setRoute(readRoute());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  const go = (r: Route, hash?: string) => {
    if (r === route && !hash) return window.scrollTo({ top: 0, behavior: "smooth" });
    location.hash = hash ?? r;
    setRoute(r);
    window.scrollTo({ top: 0 });
  };

  const syncText =
    live.state.kind === "syncing" || vaultBusy
      ? "Buscando dados novos…"
      : d.data.lastSyncAt
        ? `Dados de ${syncLabel(d.data.lastSyncAt)}`
        : demo
          ? "Dados de demonstração"
          : "Nunca sincronizado";

  const tools = (
    <div className="tools">
      {vault && (
        <>
          <button className={`icon-btn ${vaultBusy ? "spin" : ""}`} onClick={vaultRefresh} disabled={vaultBusy} aria-label="Buscar dados novos agora" title="Buscar dados novos agora">
            <Icon d="M19.5 12 A7.5 7.5 0 1 1 17.3 6.7 M19.5 4 V8.5 H15" />
          </button>
          <button className="icon-btn desk-tool" onClick={() => setPanel(true)} aria-label="Cofre" title="Cofre: token e trancar">
            <Icon d="M7 11 V8 A5 5 0 0 1 17 8 V11 M5.5 11 H18.5 V20.5 H5.5 Z M12 14.5 V17" />
          </button>
        </>
      )}
      {live.state.kind !== "off" && (
        <button
          className={`icon-btn ${live.state.kind === "syncing" ? "spin" : ""}`}
          onClick={live.syncNow}
          disabled={live.state.kind === "syncing"}
          aria-label="Buscar dados novos agora"
          title="Buscar dados novos agora"
        >
          <Icon d="M19.5 12 A7.5 7.5 0 1 1 17.3 6.7 M19.5 4 V8.5 H15" />
        </button>
      )}
      <button
        className="icon-btn"
        onClick={toggle}
        aria-pressed={hidden}
        aria-label={hidden ? "Mostrar valores" : "Ocultar valores"}
        title={hidden ? "Mostrar valores" : "Ocultar valores"}
      >
        <Icon
          d={
            hidden
              ? "M3 3 L21 21 M10.6 6.1 A9 9 0 0 1 21.5 12 A15 15 0 0 1 18 16 M6.4 7.6 A15 15 0 0 0 2.5 12 A10 10 0 0 0 14 17.7"
              : "M2.5 12 C5 7 8.5 5 12 5 C15.5 5 19 7 21.5 12 C19 17 15.5 19 12 19 C8.5 19 5 17 2.5 12 Z M12 9 A3 3 0 1 0 12 15 A3 3 0 1 0 12 9"
          }
        />
      </button>
      {!demo && !snapshot && (
        <button className="icon-btn desk-tool" onClick={() => setNotify(true)} aria-label="Notificações" title="Notificações no celular">
          <Icon d={BELL_ICON} />
        </button>
      )}
      <button className="icon-btn desk-tool" onClick={cycle} aria-label={`${THEME_LABEL[theme]}. Trocar`} title={`${THEME_LABEL[theme]}. Clique para trocar`}>
        <Icon d={THEME_ICON[theme]} />
      </button>
    </div>
  );

  return (
    <div className="app">
      <div className="scene" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </div>
      <aside className="rail">
        {/* Cópia parada do fundo, entortada pelo filtro de vidro: pintada uma vez, não a cada quadro. */}
        <div className="rail-glass" aria-hidden="true">
          <div className="scene">
            <i />
            <i />
            <i />
            <i />
          </div>
        </div>
        <a className="brand" href="#inicio" onClick={(e) => (e.preventDefault(), go("inicio"))}>
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d="M5 16.5 L10 11.5 L13 14 L19 8" />
            </svg>
          </span>
          <span className="brand-name">CFO pessoal</span>
        </a>
        <nav className="nav" aria-label="Seções">
          {ROUTES.map((r) => (
            <a
              key={r.id}
              href={`#${r.id}`}
              className={r.phone === false ? "no-phone" : undefined}
              aria-current={route === r.id ? "page" : undefined}
              onClick={(e) => (e.preventDefault(), go(r.id))}
              title={r.label}
            >
              <Icon d={r.icon} />
              <span className="lbl-long">{r.label}</span>
              <span className="lbl-short">{r.short ?? r.label}</span>
            </a>
          ))}
          <button
            type="button"
            className="nav-more phone-only"
            aria-haspopup="dialog"
            aria-expanded={more}
            aria-current={ROUTES.some((r) => r.phone === false && r.id === route) ? "page" : undefined}
            onClick={() => setMore((m) => !m)}
          >
            <Icon d={MORE_ICON} />
            <span>{ROUTES.find((r) => r.phone === false && r.id === route)?.short ?? ROUTES.find((r) => r.phone === false && r.id === route)?.label ?? "Mais"}</span>
          </button>
        </nav>
        <div className="rail-foot">
          <p className="sync">{syncText}</p>
          {tools}
          {signedIn && (
            <form method="post" action="/logout">
              <button className="rail-logout" type="submit">
                Sair
              </button>
            </form>
          )}
        </div>
      </aside>

      <div className="main-col">
        <header className="mtop">
          <a className="brand" href="#inicio" onClick={(e) => (e.preventDefault(), go("inicio"))}>
            <span className="brand-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path d="M5 16.5 L10 11.5 L13 14 L19 8" />
              </svg>
            </span>
            <span className="mtop-text">
              <span className="brand-name">CFO pessoal</span>
              <small>{syncText}</small>
            </span>
          </a>
          {tools}
        </header>

        {action.length > 0 && (
          <div className="warn" role="status">
            {action.map((w) => (
              <p key={w}>{w}</p>
            ))}
          </div>
        )}

        <main key={route} className="screen">
          {route === "inicio" && <Home d={d} go={go} />}
          {route === "transacoes" && <Transactions d={d} live={canEdit} reload={reload} />}
          {route === "analise" && <Analysis d={d} />}
          {route === "planejar" && <Plan d={d} live={canEdit} reload={reload} />}
          {route === "investimentos" && <Investments d={d} go={go} live={canEdit} reload={reload} />}
          {route === "patrimonio" && <Worth d={d} live={canEdit} reload={reload} />}
          {route === "assistente" && <Assistant d={d} live={isLive} />}
          {route === "saude" && <Health d={d} go={go} />}
          {route === "fechamento" && <MonthClose d={d} />}
          {route === "revisao" && <Review d={d} go={go} />}
        </main>

        <footer className="foot">
          {notes.length > 0 && (
            <>
              <button className="foot-notes" aria-expanded={notesOpen} aria-controls="notas" onClick={() => setNotesOpen((o) => !o)}>
                {notes.length === 1 ? "1 nota sobre o cálculo" : `${notes.length} notas sobre o cálculo`}
              </button>
              {notesOpen && (
                <div className="notes" id="notas">
                  {notes.map((w) => (
                    <p key={w}>{w}</p>
                  ))}
                </div>
              )}
            </>
          )}
          <p>
            {demo
              ? "Prévia com dados de demonstração gerados pelo próprio app. Todos os números saem dos motores testados, nenhum foi escrito à mão."
              : vault
                ? "Dados criptografados no GitHub, abertos só neste aparelho. O GitHub Actions busca dados novos a cada hora."
                : snapshot
                ? `Cópia fixa dos seus dados de ${d.data.today}. Não atualiza sozinha.`
                : "Dados do seu banco local, sincronizado com o MeuPluggy. A tela se atualiza sozinha quando chegam dados novos."}
          </p>
        </footer>
      </div>

      <PullIndicator {...ptr} />
      <div className="toast-slot" aria-live="polite">
        {live.notice && (
          <button key={live.notice.id} className="toast" onClick={live.dismiss}>
            {live.notice.text}
          </button>
        )}
        {vaultNote && (
          <button key={vaultNote.id} className="toast" onClick={() => setVaultNote(null)}>
            {vaultNote.text}
          </button>
        )}
      </div>
      {more && (
        <MoreSheet
          route={route}
          onGo={(r) => (setMore(false), go(r))}
          onClose={() => setMore(false)}
          hidden={hidden}
          onToggleHidden={toggle}
          themeLabel={THEME_LABEL[theme]}
          onTheme={cycle}
          onVault={vault ? () => (setMore(false), setPanel(true)) : undefined}
          onNotify={!demo && !snapshot ? () => (setMore(false), setNotify(true)) : undefined}
        />
      )}
      {notify && <NotifyPanel d={d} reload={reload} onClose={() => setNotify(false)} onSyncNow={vault ? () => (setNotify(false), void vaultRefresh()) : undefined} />}
      {panel && <VaultPanel onClose={() => setPanel(false)} onImported={reload} />}
    </div>
  );
}

/** Esqueleto no lugar do texto de carregamento: a tela já aparece com a forma final. */
function Skeleton() {
  return (
    <div className="app" aria-busy="true" aria-label="Carregando seus números">
      <aside className="rail">
        <span className="sk" style={{ width: 120, height: 24 }} />
      </aside>
      <div className="main-col">
        <div className="page">
          <span className="sk" style={{ width: 200, height: 18 }} />
          <div className="home-grid">
            <div className="card">
              <span className="sk" style={{ width: 160, height: 14 }} />
              <span className="sk" style={{ width: 220, height: 56, marginTop: 12 }} />
              <span className="sk" style={{ width: "100%", height: 120, marginTop: 24 }} />
            </div>
            <div className="card">
              <span className="sk" style={{ width: 160, height: 14 }} />
              <span className="sk" style={{ width: "100%", height: 160, marginTop: 12 }} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Painel do botão Mais, no celular: as seções que não cabem na barra e os ajustes. */
function MoreSheet(p: {
  route: Route;
  onGo: (r: Route) => void;
  onClose: () => void;
  hidden: boolean;
  onToggleHidden: () => void;
  themeLabel: string;
  onTheme: () => void;
  onVault?: () => void;
  onNotify?: () => void;
}) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && p.onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [p]);
  return (
    <div className="sheet-backdrop" onClick={p.onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="Mais" onClick={(e) => e.stopPropagation()}>
        <span className="sheet-grip" aria-hidden="true" />
        <ul className="sheet-list">
          {ROUTES.filter((r) => r.phone === false).map((r) => (
            <li key={r.id}>
              <button className="sheet-item" aria-current={p.route === r.id ? "page" : undefined} onClick={() => p.onGo(r.id)}>
                <span className="sheet-ico">
                  <Icon d={r.icon} />
                </span>
                <span className="sheet-text">
                  <b>{r.label}</b>
                  <small>{r.hint}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <ul className="sheet-list tools-list">
          <li>
            <button className="sheet-item" onClick={p.onToggleHidden}>
              <span className="sheet-ico">
                <Icon d="M2.5 12 C5 7 8.5 5 12 5 C15.5 5 19 7 21.5 12 C19 17 15.5 19 12 19 C8.5 19 5 17 2.5 12 Z M12 9 A3 3 0 1 0 12 15 A3 3 0 1 0 12 9" />
              </span>
              <span className="sheet-text">
                <b>{p.hidden ? "Mostrar valores" : "Ocultar valores"}</b>
              </span>
            </button>
          </li>
          <li>
            <button className="sheet-item" onClick={p.onTheme}>
              <span className="sheet-ico">
                <Icon d={THEME_ICON.system} />
              </span>
              <span className="sheet-text">
                <b>Tema</b>
                <small>{p.themeLabel}</small>
              </span>
            </button>
          </li>
          {p.onNotify && (
            <li>
              <button className="sheet-item" onClick={p.onNotify}>
                <span className="sheet-ico">
                  <Icon d={BELL_ICON} />
                </span>
                <span className="sheet-text">
                  <b>Notificações</b>
                  <small>Gastos novos, resumo da manhã, alertas</small>
                </span>
              </button>
            </li>
          )}
          {p.onVault && (
            <li>
              <button className="sheet-item" onClick={p.onVault}>
                <span className="sheet-ico">
                  <Icon d="M7 11 V8 A5 5 0 0 1 17 8 V11 M5.5 11 H18.5 V20.5 H5.5 Z M12 14.5 V17" />
                </span>
                <span className="sheet-text">
                  <b>Cofre</b>
                  <small>Token, backup, trancar</small>
                </span>
              </button>
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}
