/* Juancito Ads OS — lo poco que corre en el navegador. Sin decisiones de negocio aquí. */
(function () {
  "use strict";
  var $ = function (s, r) { return (r || document).querySelector(s); };

  // ── Paleta Ctrl K ────────────────────────────────────────────────
  var ultimoFoco = null;
  function abrirPaleta() {
    var capa = $("#paleta"); if (!capa) return;
    ultimoFoco = document.activeElement;
    capa.hidden = false;
    var q = $("#paleta-q"); q.value = ""; q.focus();
    if (window.htmx) htmx.trigger(q, "paleta-abierta");
  }
  function cerrarPaleta() {
    var capa = $("#paleta"); if (!capa || capa.hidden) return;
    capa.hidden = true;
    if (ultimoFoco && ultimoFoco.focus) ultimoFoco.focus();
  }

  // ── Cajón (menú del teléfono) con foco atrapado ──────────────────
  function abrirCajon() {
    var c = $("#cajon"); if (!c) return;
    ultimoFoco = document.activeElement;
    c.hidden = false; document.body.style.overflow = "hidden";
    var b = $("#abrir-cajon"); if (b) b.setAttribute("aria-expanded", "true");
    var x = $("#cerrar-cajon"); if (x) x.focus();
  }
  function cerrarCajon() {
    var c = $("#cajon"); if (!c || c.hidden) return;
    c.hidden = true; document.body.style.overflow = "";
    var b = $("#abrir-cajon"); if (b) { b.setAttribute("aria-expanded", "false"); b.focus(); }
  }
  function atrapar(e, cont) {
    if (e.key !== "Tab" || !cont || cont.hidden) return;
    var f = cont.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select,textarea,summary,[tabindex]:not([tabindex="-1"])');
    if (!f.length) return;
    var primero = f[0], ultimo = f[f.length - 1];
    if (e.shiftKey && document.activeElement === primero) { e.preventDefault(); ultimo.focus(); }
    else if (!e.shiftKey && document.activeElement === ultimo) { e.preventDefault(); primero.focus(); }
  }

  document.addEventListener("click", function (e) {
    var t = e.target.closest ? e.target : null; if (!t) return;
    if (t.closest("[data-abrir-paleta]")) { e.preventDefault(); abrirPaleta(); return; }
    if (t.closest("#abrir-cajon")) { e.preventDefault(); abrirCajon(); return; }
    if (t.closest("#cerrar-cajon")) { e.preventDefault(); cerrarCajon(); return; }
    var capa = $("#paleta");
    if (capa && !capa.hidden && t === capa) cerrarPaleta();
    if (t.closest("#cajon a")) cerrarCajon();
    if (t.closest("#paleta-res a")) cerrarPaleta();
  });

  document.addEventListener("keydown", function (e) {
    var mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === "k" || e.key === "K")) { e.preventDefault(); abrirPaleta(); return; }
    if (mod && (e.key === "j" || e.key === "J")) { e.preventDefault(); window.location.href = "/guia"; return; }
    if (e.key === "Escape") { cerrarPaleta(); cerrarCajon(); return; }
    atrapar(e, $("#cajon"));
    var capa = $("#paleta");
    if (capa && !capa.hidden && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      var items = Array.prototype.slice.call(capa.querySelectorAll("#paleta-res a"));
      if (!items.length) return;
      e.preventDefault();
      var i = items.indexOf(document.activeElement);
      var j = e.key === "ArrowDown" ? Math.min(items.length - 1, i + 1) : Math.max(-1, i - 1);
      if (j < 0) $("#paleta-q").focus(); else items[j].focus();
    }
  });

  // ── Recoger automáticamente la barra lateral (preferencia del navegador) ──
  function aplicarRecoger() {
    var r = false;
    try { r = localStorage.getItem("os-recoger") === "1"; } catch (_) {}
    document.documentElement.classList.toggle("recoger", r);
    var cb = $("#recoger"); if (cb) cb.checked = r;
  }
  document.addEventListener("change", function (e) {
    if (e.target && e.target.id === "recoger") {
      try { localStorage.setItem("os-recoger", e.target.checked ? "1" : "0"); } catch (_) {}
      aplicarRecoger();
    }
  });

  // ── Editor de líneas: agregar, quitar y llenar la descripción del artículo ──
  document.addEventListener("click", function (e) {
    var t = e.target && e.target.closest ? e.target : null; if (!t) return;
    var agregar = t.closest("[data-agregar]");
    if (agregar) {
      var ed = agregar.closest("[data-lineas]"); if (!ed) return;
      var plantilla = ed.querySelector("template[data-plantilla]"); var filas = ed.querySelector("[data-filas]");
      if (!plantilla || !filas) return;
      var n = filas.children.length + 1000;
      var div = document.createElement("div");
      div.innerHTML = plantilla.innerHTML.replace(/-999"/g, "-" + n + '"');
      var nueva = div.firstElementChild; filas.appendChild(nueva);
      var sel = nueva.querySelector("select"); if (sel) sel.focus();
      return;
    }
    var quitar = t.closest("[data-quitar]");
    if (quitar) {
      var fila = quitar.closest("[data-linea]"); var cont = fila && fila.parentElement;
      if (!fila || !cont) return;
      if (cont.children.length > 1) fila.remove();
      else fila.querySelectorAll("input").forEach(function (i) { i.value = ""; });
    }
  });
  document.addEventListener("change", function (e) {
    var sel = e.target; if (!sel || !sel.matches || !sel.matches("select[data-art]")) return;
    var fila = sel.closest("[data-linea]"); var op = sel.options[sel.selectedIndex];
    if (!fila || !op) return;
    var desc = fila.querySelector("input[data-desc]"); var precio = fila.querySelector("input[data-precio]");
    if (desc && !desc.value && op.dataset.desc) desc.value = op.dataset.desc;
    if (precio && op.dataset.precio) precio.placeholder = op.dataset.precio;
  });

  // ── QR de la verificación en dos pasos (lo dibuja aquí, sin mandar el secreto a nadie) ──
  function pintarQr() {
    var el = $("#qr[data-qr]"); if (!el || el.dataset.hecho) return;
    function dibujar() {
      try {
        var q = window.qrcode(0, "M"); q.addData(el.dataset.qr); q.make();
        el.innerHTML = q.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
        var svg = el.querySelector("svg"); if (svg) { svg.style.width = "220px"; svg.style.height = "220px"; }
        el.dataset.hecho = "1";
      } catch (_) {}
    }
    if (window.qrcode) return dibujar();
    var s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js";
    s.onload = dibujar; document.head.appendChild(s);
  }

  function alCargar() { aplicarRecoger(); pintarQr(); cerrarCajon(); cerrarPaleta(); }
  document.addEventListener("DOMContentLoaded", alCargar);
  document.addEventListener("htmx:load", function () { aplicarRecoger(); pintarQr(); });

  // ── En vivo (bandeja y chat abierto): se refrescan solos sin perder el lugar ──
  var chatAbajo = true, chatPos = 0, chatNuevo = false;
  function chatEnCaja(t) { return t.scrollHeight > t.clientHeight + 2; }
  document.addEventListener("htmx:beforeSwap", function (e) {
    var t = e.detail.target;
    if (!t || t.id !== "chat" || !e.detail.shouldSwap) return;
    var doc = document.documentElement;
    chatAbajo = chatEnCaja(t)
      ? t.scrollHeight - t.scrollTop - t.clientHeight < 80
      : window.innerHeight + window.scrollY >= doc.scrollHeight - 160;
    chatPos = t.scrollTop; chatNuevo = true;
  });
  document.addEventListener("htmx:afterSettle", function () {
    if (!chatNuevo) return; chatNuevo = false;
    var t = $("#chat"); if (!t) return;
    if (chatEnCaja(t)) t.scrollTop = chatAbajo ? t.scrollHeight : chatPos;
    else if (chatAbajo) window.scrollTo(0, document.documentElement.scrollHeight);
  });
  // Al volver a la pestaña no espera al próximo turno.
  document.addEventListener("visibilitychange", function () {
    if (document.hidden || !window.htmx) return;
    document.querySelectorAll("[data-vivo]").forEach(function (el) { htmx.trigger(el, "vivo"); });
  });

  // htmx: los 422 (formulario con errores) y 4xx/5xx también se muestran.
  document.addEventListener("htmx:beforeSwap", function (e) {
    var s = e.detail.xhr && e.detail.xhr.status;
    // Lo que se refresca solo nunca pinta un error encima de lo que ya se ve.
    var elt = e.detail.elt || (e.detail.requestConfig && e.detail.requestConfig.elt);
    if (elt && elt.hasAttribute && elt.hasAttribute("data-vivo")) { if (s !== 200) e.detail.shouldSwap = false; return; }
    if (s === 422 || s === 400 || s === 401 || s === 403 || s === 404 || s === 409 || s === 423 || s >= 500) {
      e.detail.shouldSwap = true; e.detail.isError = false;
    }
  });

  // ── Colores del logo: el navegador solo lo achica; el servidor decide ──
  // Al escoger el archivo, se reduce a 64 × 64, se mandan los píxeles y vuelven
  // los colores. El propuesto queda puesto en «Color principal»; la persona lo
  // guarda o toca otro.
  function coloresDelLogo(input) {
    var form = input.form; if (!form || !input.files || !input.files[0]) return;
    var oculto = form.querySelector("[data-pixeles-logo]");
    var destino = form.querySelector("[data-colores-destino]");
    var color = form.querySelector('input[type="color"][name="color_acento"]');
    if (!oculto || !destino) return;
    oculto.value = ""; destino.textContent = "";
    var url = URL.createObjectURL(input.files[0]);
    var img = new Image();
    img.onload = function () {
      try {
        var lado = 64, cv = document.createElement("canvas");
        cv.width = lado; cv.height = lado;
        var cx = cv.getContext("2d");
        var k = Math.min(lado / (img.naturalWidth || lado), lado / (img.naturalHeight || lado));
        var w = Math.max(1, Math.round((img.naturalWidth || lado) * k)), h = Math.max(1, Math.round((img.naturalHeight || lado) * k));
        cx.drawImage(img, (lado - w) / 2, (lado - h) / 2, w, h);
        var px = cx.getImageData(0, 0, lado, lado).data, bin = "";
        for (var i = 0; i < px.length; i++) bin += String.fromCharCode(px[i]);
        oculto.value = btoa(bin);
      } catch (err) { URL.revokeObjectURL(url); return; }
      URL.revokeObjectURL(url);
      var cuerpo = new URLSearchParams(); cuerpo.set("pixeles", oculto.value);
      fetch("/ajustes/marca/colores", { method: "POST", body: cuerpo, credentials: "same-origin" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (p) { if (p) pintarColores(destino, color, p); })
        .catch(function () {});
    };
    img.onerror = function () { URL.revokeObjectURL(url); };
    img.src = url;
  }
  function pintarColores(destino, color, p) {
    destino.textContent = "";
    if (!p.colores || !p.colores.length) return;
    var nota = document.createElement("span"); nota.className = "ayuda-texto";
    if (p.propuesto && color) {
      color.value = p.propuesto;
      nota.textContent = "Colores de su logo. Le pusimos " + p.propuesto + " como color principal: guarde para usarlo, o toque otro.";
    } else {
      nota.textContent = "Colores de su logo. No tiene un color que sirva de principal (es blanco, negro o gris): deje el actual o toque uno.";
    }
    var fila = document.createElement("div"); fila.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;margin-top:6px";
    p.colores.forEach(function (c) {
      var b = document.createElement("button"); b.type = "button";
      b.style.cssText = "background:" + c + ";min-width:44px;min-height:44px;border-radius:10px;border:2px solid var(--line, #ccd);box-shadow:inset 0 0 0 2px rgba(255,255,255,.6)";
      b.title = c; b.setAttribute("aria-label", "Usar " + c + (c === p.propuesto ? " (propuesto)" : ""));
      b.setAttribute("aria-pressed", String(!!color && color.value.toUpperCase() === c.toUpperCase()));
      b.addEventListener("click", function () {
        if (!color) return;
        color.value = c;
        fila.querySelectorAll("button").forEach(function (o) { o.setAttribute("aria-pressed", String(o === b)); });
      });
      fila.appendChild(b);
    });
    destino.appendChild(nota); destino.appendChild(fila);
  }
  document.addEventListener("change", function (e) {
    var t = e.target;
    if (t && t.matches && t.matches("input[type=file][data-colores-logo]")) coloresDelLogo(t);
  });
})();
