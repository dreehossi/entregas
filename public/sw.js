// Service worker simples: rede primeiro, com a "casca" da app em cache para abrir sem rede.
var V = "entregas-v3";
var CASCA = ["/", "/cliente.html", "/courier.html", "/style.css", "/common.js", "/mapa.js", "/pagamento.js", "/icon.svg", "/icon-192.png"];
self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(V).then(function (c) { return c.addAll(CASCA); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== V; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener("fetch", function (e) {
  var r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== location.origin) return;
  if (u.pathname.indexOf("/api/") === 0 || u.pathname === "/ws" || u.pathname === "/health" || u.pathname.indexOf("/admin") === 0) return;
  e.respondWith(
    fetch(r).then(function (res) {
      if (res.ok) { var c = res.clone(); caches.open(V).then(function (ca) { ca.put(r, c); }); }
      return res;
    }).catch(function () { return caches.match(r); })
  );
});
