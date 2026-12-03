self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((liste) => {
      if (liste.length > 0) return liste[0].focus();
      return clients.openWindow("/");
    })
  );
});
