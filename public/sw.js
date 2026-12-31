// Self-unregistering cleanup Service Worker to evict any old cached PWA on fun.rideout.xyz
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
      await self.registration.unregister();
      const clients = await self.clients.matchAll({ type: 'window' });
      for (const c of clients) {
        if ('navigate' in c) c.navigate(c.url).catch(() => {});
      }
    })()
  );
});
