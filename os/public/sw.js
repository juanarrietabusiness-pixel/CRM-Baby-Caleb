/* Juancito Ads OS — lo mínimo para instalarse como aplicación y mostrar avisos.
   No guarda ninguna página ni dato de la empresa: solo la hoja de «sin conexión». */
var CAJA = "os-1";
self.addEventListener("install", function (e) { e.waitUntil(caches.open(CAJA).then(function (c) { return c.add("/sin-conexion.html"); }).then(function () { return self.skipWaiting(); })); });
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== CAJA; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); }));
});
self.addEventListener("fetch", function (e) {
  if (e.request.mode !== "navigate" || e.request.method !== "GET") return;
  e.respondWith(fetch(e.request).catch(function () { return caches.match("/sin-conexion.html"); }));
});
self.addEventListener("notificationclick", function (e) {
  e.notification.close();
  var url = (e.notification.data && e.notification.data.url) || "/conversaciones";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (cs) {
    if (cs.length) return cs[0].focus().then(function (c) { return c.navigate(url); });
    return self.clients.openWindow(url);
  }));
});
