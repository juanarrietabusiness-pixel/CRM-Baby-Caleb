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
// Un aviso del negocio (viene cifrado: solo lo abre este equipo). Si es de un cliente, se contesta ahí mismo.
self.addEventListener("push", function (e) {
  var d = {}; try { d = e.data.json(); } catch (_) {}
  var o = { body: d.texto || "", tag: d.marca || "aviso", renotify: true, icon: "/icono-192.png", badge: "/icono-192.png", data: { url: d.url || "/", conv: d.conv || "" } };
  if (d.conv) o.actions = [{ action: "responder", type: "text", title: "Responder", placeholder: "Escriba su respuesta…" }, { action: "abrir", title: "Abrir el chat" }];
  e.waitUntil(self.registration.showNotification(d.titulo || "Aviso", o));
});
function abrir(url) {
  return self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (cs) {
    if (cs.length) return cs[0].focus().then(function (c) { return c.navigate(url); });
    return self.clients.openWindow(url);
  });
}
/** Contesta con la sesión de la persona. Si se cerró o no salió, se le dice y se le guarda lo que escribió. */
function responder(conv, texto) {
  var ruta = "/conversaciones/" + encodeURIComponent(conv);
  return fetch(ruta + "/responder", { method: "POST", credentials: "same-origin", redirect: "manual", headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Chat": "1" }, body: "texto=" + encodeURIComponent(texto) })
    .then(function (r) { if (!r.ok || r.headers.get("X-Aviso")) throw 0; })
    .catch(function () {
      return self.registration.showNotification("No salió su respuesta", { body: "Toque para entrar y enviarla: «" + texto + "»", tag: "conv-" + conv, icon: "/icono-192.png", requireInteraction: true, data: { url: ruta + "?borrador=" + encodeURIComponent(texto.slice(0, 1000)) } });
    });
}
self.addEventListener("notificationclick", function (e) {
  e.notification.close();
  var d = e.notification.data || {}, texto = (e.reply || "").trim();
  e.waitUntil(e.action === "responder" && d.conv && texto ? responder(d.conv, texto) : abrir(d.url || "/conversaciones"));
});
