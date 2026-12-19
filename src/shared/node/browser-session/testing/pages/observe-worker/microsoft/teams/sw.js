// The service worker of the fixture client. It answers each worker script itself, from the network address without
// the query, as a client's cache can do. A request for any other address goes to the network as it is.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && url.pathname.startsWith('/v2/worker/'))
    event.respondWith(fetch(`${url.pathname}?mode=global`));
});
