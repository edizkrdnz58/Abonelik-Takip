const CACHE_ADI = "abonelik-statik-v2";
const STATIK_DOSYALAR = [
  "/tema.css",
  "/manifest.json",
  "/offline.html",
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_ADI).then((cache) => cache.addAll(STATIK_DOSYALAR)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((adlar) =>
      Promise.all(adlar.filter((ad) => ad !== CACHE_ADI).map((ad) => caches.delete(ad)))
    )
  );
  self.clients.claim();
});

// Yalnızca sayfa gezinmelerinde çevrimdışı yedeği ve sabit statik dosyalar için ağ-öncelikli önbellek kullan; API ve HTML sayfalarını asla önbelleğe alma
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).catch(() => caches.match("/offline.html"))
    );
    return;
  }

  if (!STATIK_DOSYALAR.includes(url.pathname)) return;

  event.respondWith(
    fetch(req)
      .then((yanit) => {
        if (yanit && yanit.ok) {
          const kopya = yanit.clone();
          caches.open(CACHE_ADI).then((cache) => cache.put(req, kopya)).catch(() => {});
        }
        return yanit;
      })
      .catch(() => caches.match(req))
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((liste) => {
      if (liste.length > 0) return liste[0].focus();
      return clients.openWindow("/");
    })
  );
});
