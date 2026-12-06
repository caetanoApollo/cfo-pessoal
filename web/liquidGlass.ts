/**
 * Simulação do vidro líquido da Apple: o que está atrás de um painel é desfocado de leve e, perto da
 * borda, entortado como por uma lente convexa.
 *
 * Como funciona: para cada tamanho de painel, um filtro SVG monta, só com primitivas, um mapa de
 * deslocamento: neutro no centro e apontando para dentro na faixa da borda (o "bisel"). O filtro entra
 * como filter numa cópia do fundo dentro do painel, então o fundo dobra na borda, como
 * no vidro de verdade.
 *
 * Só o Chromium (Chrome, Edge, Opera) aplica filtro SVG em backdrop-filter. Nos outros navegadores
 * nada muda e fica o desfoque comum do CSS. Quem pede menos transparência no sistema também fica sem.
 */

interface Profile {
  /** Desfoque do fundo, em px. */
  blur: number;
  /** Força máxima do deslocamento, em px. */
  scale: number;
  /** Largura da faixa da borda que refrata, em px. */
  bezel: number;
  /** Saturação aplicada depois, como no vidro da Apple. */
  saturate: number;
}

/**
 * Só a barra lateral. Filtro SVG em backdrop-filter roda na CPU no Chromium e é refeito a cada quadro
 * de rolagem, mesmo num painel parado; nos cards isso derrubava a rolagem para uns 7 quadros por
 * segundo. Por isso o filtro vai como filter comum numa cópia do fundo que fica dentro da barra
 * (.rail-glass): o fundo é fixo, então a cópia é pintada uma vez e reaproveitada.
 */
const PROFILES: [string, Profile][] = [[".rail-glass", { blur: 1.5, scale: 64, bezel: 22, saturate: 1.8 }]];
const SELECTOR = PROFILES.map(([s]) => s).join(", ");
const NS = "http://www.w3.org/2000/svg";

export function liquidGlassSupported(): boolean {
  if (typeof window === "undefined") return false;
  const ua = navigator.userAgent;
  if (!/Chrome\/\d+|Chromium\/\d+|Edg\/\d+/.test(ua)) return false;
  if (matchMedia("(prefers-reduced-transparency: reduce)").matches) return false;
  return true;
}

let host: SVGSVGElement | null = null;
const filters = new Map<string, string>(); // chave do tamanho e perfil -> id do filtro

function ensureHost(): SVGSVGElement {
  if (host) return host;
  host = document.createElementNS(NS, "svg");
  host.setAttribute("aria-hidden", "true");
  host.setAttribute("width", "0");
  host.setAttribute("height", "0");
  host.style.position = "absolute";
  host.style.pointerEvents = "none";
  document.body.appendChild(host);
  return host;
}

/**
 * Rampa de uma borda, feita só com primitivas do filtro. O Chromium ignora feImage e sub-regiões de
 * feFlood dentro de backdrop-filter, então cada faixa é um feFlood do tamanho todo empurrado por
 * feOffset até sobrar só a tira da borda. Três tiras sobrepostas (bisel inteiro, 2/3 e 1/3) e um
 * desfoque viram uma rampa suave: forte na borda, zero no fim do bisel.
 */
function ramp(name: string, side: "l" | "r" | "t" | "b", channel: "r" | "g", w: number, h: number, bezel: number): string {
  const strips = [1, 2 / 3, 1 / 3]
    .map((f, i) => {
      const len = Math.max(1, Math.round(bezel * f));
      const [dx, dy] = side === "l" ? [-(w - len), 0] : side === "r" ? [w - len, 0] : side === "t" ? [0, -(h - len)] : [0, h - len];
      return `<feFlood flood-color="#fff" flood-opacity="0.36" result="${name}f${i}"/><feOffset in="${name}f${i}" dx="${dx}" dy="${dy}" result="${name}p${i}"/>`;
    })
    .join("");
  const row = (on: boolean) => (on ? "0 0 0 1.4 0" : "0 0 0 0 0");
  return `${strips}
    <feMerge result="${name}m"><feMergeNode in="${name}p0"/><feMergeNode in="${name}p1"/><feMergeNode in="${name}p2"/></feMerge>
    <feGaussianBlur in="${name}m" stdDeviation="${(bezel / 7).toFixed(2)}" result="${name}s"/>
    <feColorMatrix in="${name}s" type="matrix" values="${row(channel === "r")} ${row(channel === "g")} 0 0 0 0 0 0 0 0 0 1" result="${name}"/>`;
}

/**
 * Filtro de um painel: desfoque leve, depois o deslocamento. O mapa é cinza neutro no meio e, na faixa
 * da borda, aponta para dentro (vermelho = x, verde = y). Assim o fundo perto da borda é puxado de
 * dentro, como numa lente convexa, e o miolo fica parado.
 */
function filterFor(w: number, h: number, p: Profile): string {
  const bezel = Math.max(4, Math.min(p.bezel, Math.floor(Math.min(w, h) / 2.5)));
  const scale = Math.round(p.scale * (bezel / p.bezel));
  const key = `${w}x${h}|${p.blur}|${scale}|${bezel}|${p.saturate}`;
  const hit = filters.get(key);
  if (hit) return hit;
  const id = `lg${filters.size}`;
  const f = document.createElementNS(NS, "filter");
  f.setAttribute("id", id);
  f.setAttribute("x", "0");
  f.setAttribute("y", "0");
  f.setAttribute("width", String(w));
  f.setAttribute("height", String(h));
  f.setAttribute("filterUnits", "userSpaceOnUse");
  f.setAttribute("primitiveUnits", "userSpaceOnUse");
  f.setAttribute("color-interpolation-filters", "sRGB");
  f.innerHTML = `
    ${ramp("L", "l", "r", w, h, bezel)}${ramp("R", "r", "r", w, h, bezel)}${ramp("T", "t", "g", w, h, bezel)}${ramp("B", "b", "g", w, h, bezel)}
    <feComposite in="L" in2="R" operator="arithmetic" k1="0.5" k2="0.5" k3="-0.5" k4="0.5" result="X"/>
    <feComposite in="T" in2="B" operator="arithmetic" k1="0.5" k2="0.5" k3="-0.5" k4="0.5" result="Y"/>
    <feComposite in="X" in2="Y" operator="arithmetic" k1="0" k2="1" k3="1" k4="-0.502" result="map"/>
    <feGaussianBlur in="SourceGraphic" stdDeviation="${p.blur}" result="blurred"/>
    <feDisplacementMap in="blurred" in2="map" scale="${scale}" xChannelSelector="R" yChannelSelector="G" result="bent"/>
    <feColorMatrix in="bent" type="saturate" values="${p.saturate}"/>`;
  ensureHost().appendChild(f);
  filters.set(key, id);
  return id;
}

function profileOf(el: Element): Profile | null {
  for (const [sel, p] of PROFILES) if (el.matches(sel)) return p;
  return null;
}

function apply(el: HTMLElement) {
  // No celular a barra fica sobre conteúdo que rola: a refração custaria a cada quadro.
  const p = matchMedia("(min-width: 640px)").matches ? profileOf(el) : null;
  const w = Math.round(el.offsetWidth);
  const h = Math.round(el.offsetHeight);
  if (!p || w < 12 || h < 12) {
    el.style.removeProperty("filter");
    if (el.classList.contains("lg-on")) el.classList.remove("lg-on");
    return;
  }
  const id = filterFor(w, h, p);
  if (el.style.getPropertyValue("filter") !== `url(#${id})`) el.style.setProperty("filter", `url(#${id})`);
  if (!el.classList.contains("lg-on")) el.classList.add("lg-on");
}

/**
 * Liga o vidro líquido em todos os painéis da tela, inclusive os que aparecem depois (troca de aba,
 * editor aberto, lista paginada). Cada mudança de tamanho refaz o filtro do painel.
 */
export function installLiquidGlass() {
  if (!liquidGlassSupported()) return;
  document.documentElement.classList.add("liquid");
  const ro = new ResizeObserver((entries) => {
    for (const e of entries) apply(e.target as HTMLElement);
  });
  const watched = new WeakSet<Element>();
  let queued = false;
  const scan = () => {
    queued = false;
    document.querySelectorAll<HTMLElement>(SELECTOR).forEach((el) => {
      if (watched.has(el)) {
        return;
      }
      watched.add(el);
      ro.observe(el);
    });
    // Quem deixou de casar com o seletor (deixou de ser o item ativo) perde o filtro.
    document.querySelectorAll<HTMLElement>(".lg-on").forEach((el) => {
      if (!el.matches(SELECTOR)) {
        el.style.removeProperty("filter");
        el.classList.remove("lg-on");
        ro.unobserve(el);
        watched.delete(el);
      }
    });
  };
  new MutationObserver(() => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(scan);
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: false });
  scan();
}
