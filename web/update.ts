/**
 * Atualização do próprio app. O service worker não guarda cache, mas o app aberto na tela de início
 * segue com o código que carregou, e o GitHub Pages guarda o index.html por alguns minutos. Aqui o
 * app pergunta ao site qual é a versão publicada (version.json, sem cache) e, se for outra, recarrega
 * com um endereço novo, que passa por cima do cache.
 */

/** A versão publicada, quando é diferente desta; null quando é a mesma ou não deu para saber. */
export async function newerBuild(): Promise<string | null> {
  try {
    const res = await fetch(`./version.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return null;
    const { build } = (await res.json()) as { build?: unknown };
    return typeof build === "string" && build && build !== __BUILD_ID__ ? build : null;
  } catch {
    return null;
  }
}

/** Atualiza o service worker e recarrega a página na versão nova, na mesma tela. */
export async function applyBuild(build: string): Promise<void> {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    await reg?.update();
  } catch {
    /* sem service worker: a recarga basta */
  }
  const url = new URL(location.href);
  url.searchParams.set("v", build);
  location.replace(url.href);
}
