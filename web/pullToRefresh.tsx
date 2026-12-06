import { useEffect, useRef, useState } from "react";

/**
 * Puxar para atualizar. No app instalado na tela de início o iPhone não tem esse gesto, e o quique
 * da rolagem mostrava o fundo desfocado acima da barra; o quique fica desligado no CSS
 * (overscroll-behavior) e o gesto é feito aqui.
 */
const THRESHOLD = 70;
const MAX = 110;

export function usePullToRefresh(onRefresh: () => Promise<void>, enabled = true) {
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);
  const start = useRef<number | null>(null);
  const run = useRef(onRefresh);
  run.current = onRefresh;

  useEffect(() => {
    if (!enabled) return;
    const blocked = () => busy || !!document.querySelector('[role="dialog"]') || window.scrollY > 0;
    const down = (e: TouchEvent) => {
      start.current = e.touches.length === 1 && !blocked() ? e.touches[0]!.clientY : null;
    };
    const move = (e: TouchEvent) => {
      if (start.current === null) return;
      const dy = e.touches[0]!.clientY - start.current;
      if (dy <= 0 || window.scrollY > 0) {
        start.current = null;
        setPull(0);
        return;
      }
      // Resistência: quanto mais puxa, menos anda.
      e.preventDefault();
      setPull(Math.min(MAX, dy * 0.55));
    };
    const up = async () => {
      if (start.current === null) return;
      start.current = null;
      setPull((p) => {
        if (p >= THRESHOLD) {
          setBusy(true);
          run.current().finally(() => setBusy(false));
        }
        return 0;
      });
    };
    window.addEventListener("touchstart", down, { passive: true });
    window.addEventListener("touchmove", move, { passive: false });
    window.addEventListener("touchend", up);
    window.addEventListener("touchcancel", up);
    return () => {
      window.removeEventListener("touchstart", down);
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", up);
      window.removeEventListener("touchcancel", up);
    };
  }, [enabled, busy]);

  return { pull, busy, ready: pull >= THRESHOLD };
}

/** Indicador que desce junto com o dedo e gira enquanto atualiza. */
export function PullIndicator({ pull, busy, ready }: { pull: number; busy: boolean; ready: boolean }) {
  if (!pull && !busy) return null;
  const y = busy ? 56 : pull;
  return (
    <div className="ptr" style={{ transform: `translate(-50%, ${y - 44}px)` }} role="status" aria-live="polite">
      <svg viewBox="0 0 24 24" className={busy ? "spin" : ""} style={busy ? undefined : { transform: `rotate(${pull * 3}deg)` }} aria-hidden="true">
        <path d="M19.5 12 A7.5 7.5 0 1 1 17.3 6.7 M19.5 4 V8.5 H15" />
      </svg>
      <span className="sr-only">{busy ? "Atualizando" : ready ? "Solte para atualizar" : "Puxe para atualizar"}</span>
    </div>
  );
}
