// Service worker mínimo: só mostra e abre as notificações do resumo semanal. Não guarda cache, para
// a tela nunca servir números velhos.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      const open = list.find((c) => "focus" in c);
      if (open) return open.focus();
      return self.clients.openWindow(e.notification.data?.url || "./");
    }),
  );
});
