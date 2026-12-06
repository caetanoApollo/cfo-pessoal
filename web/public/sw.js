// Service worker mínimo: mostra as notificações (resumo semanal local e Web Push do sync) e abre o
// app ao tocar. Não guarda cache, para a tela nunca servir números velhos.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let n = { title: "CFO pessoal", body: "Abra o app para ver as novidades.", tag: "cfo", url: "./" };
  try {
    if (e.data) n = { ...n, ...e.data.json() };
  } catch {
    /* aviso sem JSON: fica o texto padrão */
  }
  // Número no ícone do app: o que precisa da sua atenção (para revisar, banco com problema).
  const badge =
    typeof n.count === "number" && "setAppBadge" in self.navigator
      ? (n.count > 0 ? self.navigator.setAppBadge(n.count) : self.navigator.clearAppBadge()).catch(() => {})
      : Promise.resolve();
  e.waitUntil(
    Promise.all([badge, self.registration.showNotification(n.title, { body: n.body, tag: n.tag, icon: "./icon-192.png", badge: "./icon-192.png", data: { url: n.url } })]),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || "./", self.registration.scope).href;
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      const open = list.find((c) => "focus" in c);
      if (open) return open.navigate ? open.navigate(url).then((c) => (c || open).focus()) : open.focus();
      return self.clients.openWindow(url);
    }),
  );
});
