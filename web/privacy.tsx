import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Cents } from "../src/domain/money";
import { brl, compact } from "./format";

const KEY = "cfo.hidden";
const Ctx = createContext<{ hidden: boolean; toggle: () => void }>({ hidden: false, toggle: () => {} });

function load(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function PrivacyProvider({ children }: { children: ReactNode }) {
  const [hidden, setHidden] = useState(load);
  const toggle = useCallback(() => {
    setHidden((h) => {
      try {
        localStorage.setItem(KEY, h ? "0" : "1");
      } catch {
        /* sem armazenamento: vale só nesta sessão */
      }
      return !h;
    });
  }, []);
  return <Ctx.Provider value={{ hidden, toggle }}>{children}</Ctx.Provider>;
}

export const usePrivacy = () => useContext(Ctx);

/** Valor monetário que respeita o modo de valores ocultos. Com animate, conta do valor anterior até o novo. */
export function M({ v, short, signed, className, animate }: { v: Cents; short?: boolean; signed?: boolean; className?: string; animate?: boolean }) {
  const { hidden } = usePrivacy();
  const shown = useCountUp(v, !!animate && !hidden);
  const text = hidden ? "R$ ••••" : (signed && shown > 0n ? "+" : "") + (short ? compact(shown) : brl(shown));
  const m = /^([+-]?)R\$ (.*)$/.exec(text);
  return (
    <span className={`money ${className ?? ""}`}>
      {m ? (
        <>
          {m[1]}
          <span className="cur">R$</span>
          {"\u00a0"}
          {m[2]}
        </>
      ) : (
        text
      )}
    </span>
  );
}

const reduceMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Anima centavos de um valor ao outro em ~600 ms, com desaceleração no fim. Na primeira montagem
 * parte de zero. Sem animação quando o sistema pede movimento reduzido.
 */
export function useCountUp(target: Cents, on: boolean, ms = 650): Cents {
  const [shown, setShown] = useState<Cents>(on && !reduceMotion() ? 0n : target);
  const from = useRef<Cents>(shown);
  useEffect(() => {
    if (!on || reduceMotion()) {
      from.current = target;
      setShown(target);
      return;
    }
    const start = performance.now();
    const a = Number(from.current);
    const b = Number(target);
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      const v = k === 1 ? target : BigInt(Math.round(a + (b - a) * e));
      from.current = v;
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, on, ms]);
  return shown;
}
