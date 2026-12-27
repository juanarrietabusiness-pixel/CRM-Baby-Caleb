/* Juancito Ads OS — lo poco que corre en el navegador. Sin decisiones de negocio aquí. */
(function () {
  "use strict";
  var $ = function (s, r) { return (r || document).querySelector(s); };

  // ── Un toque, una vez: el botón se bloquea y lo dice desde el primer clic ──
  // El servidor tiene su propio candado (sinRepetir); esto es para que se VEA.
  var escribioEn = 0;
  function ocupar(form, boton) {
    if (form.dataset.enviando) return false;
    form.dataset.enviando = "1";
    var propios = Array.prototype.slice.call(form.querySelectorAll("button:not([type=button]),input[type=submit]"));
    if (form.id) propios = propios.concat(Array.prototype.slice.call(document.querySelectorAll('button[form="' + form.id + '"]')));
    boton = boton && propios.indexOf(boton) >= 0 ? boton : propios[0];
    form._antes = propios.map(function (b) { return [b, b.innerHTML, b.disabled]; });
    propios.forEach(function (b) { b.disabled = true; });
    if (boton && boton.tagName === "BUTTON") {
      boton.classList.add("ocupado"); boton.setAttribute("aria-busy", "true");
      if (boton.textContent.trim()) boton.textContent = boton.dataset.ocupado || "Guardando…";
      else boton.textContent = "";
    }
    return true;
  }
  function soltar(form) {
    if (!form || !form._antes) return;
    form._antes.forEach(function (x) { x[0].innerHTML = x[1]; x[0].disabled = x[2]; x[0].classList.remove("ocupado"); x[0].removeAttribute("aria-busy"); });
    form._antes = null; delete form.dataset.enviando;
  }
  function esEscritura(d) { return d && d.requestConfig && d.requestConfig.verb && d.requestConfig.verb !== "get"; }
  document.addEventListener("htmx:configRequest", function (e) {
    var d = e.detail;
    if (d.verb !== "get") {
      if (d.target === document.body) d.headers["X-Directo"] = "1";
    } else if (Date.now() - escribioEn < 7000) {
      // Recién se guardó algo: nada de páginas traídas antes de guardar.
      d.headers["Cache-Control"] = "no-cache";
    }
  });
  document.addEventListener("htmx:beforeRequest", function (e) {
    var d = e.detail;
    if (esEscritura(d)) {
      var form = d.elt.closest && d.elt.closest("form");
      if (form) {
        var ev = d.requestConfig.triggeringEvent;
        if (!ocupar(form, ev && ev.submitter)) { e.preventDefault(); return; }
      }
      escribioEn = Date.now();
      if (form && form.hasAttribute("data-chat-form")) mandarEnChat(form);
    }
    if (d.target === document.body) document.documentElement.classList.add("cargando");
  });
  document.addEventListener("htmx:afterRequest", function (e) {
    var d = e.detail;
    if (esEscritura(d)) {
      var form = d.elt.closest && d.elt.closest("form");
      escribioEn = Date.now(); soltar(form);
      if (form && form.hasAttribute("data-chat-form") && d.xhr.status !== 200) devolverAlRedactor(form, d.xhr.status === 422 ? d.xhr.responseText : "");
      var av = d.xhr.getResponseHeader && d.xhr.getResponseHeader("X-Aviso");
      if (av) { av = decodeURIComponent(av).split("|"); decir(av.slice(1).join("|"), av[0]); }
    }
    if (d.xhr.status) conexion(true);
    document.documentElement.classList.remove("cargando");
  });
  document.addEventListener("htmx:sendError", function (e) {
    conexion(false);
    // Lo que se refresca solo no estaba guardando nada: basta la franja de arriba.
    if (!esEscritura(e.detail)) return;
    decir("No hay conexión. No se guardó: revise su internet y vuelva a tocar el botón.", "bad");
  });
  // Los formularios que no pasan por htmx (subir archivos): el mismo bloqueo.
  document.addEventListener("submit", function (e) {
    var f = e.target;
    if (e.defaultPrevented || !f || (f.method || "get").toLowerCase() === "get") return;
    var sinHtmx = f.closest('[hx-boost="false"],[data-hx-boost="false"]') || !document.body.hasAttribute("hx-boost");
    if (!sinHtmx || f.hasAttribute("hx-post")) return;
    if (f.dataset.enviando) { e.preventDefault(); return; }
    var b = e.submitter;
    // Después de este turno: si se deshabilita antes, el botón no manda su propio valor.
    setTimeout(function () { if (!e.defaultPrevented) ocupar(f, b); }, 0);
  });
  window.addEventListener("pageshow", function (e) { if (e.persisted) document.querySelectorAll("form[data-enviando]").forEach(soltar); });

  function decir(texto, tono) {
    var caja = $("#toast-root"); if (!caja) return;
    var d = document.createElement("div");
    d.className = "aviso aviso-" + (tono || "ok"); d.style.background = "var(--raise)";
    d.textContent = texto; caja.appendChild(d);
    setTimeout(function () { d.remove(); }, 6000);
  }

  // Preguntar antes de lo que se hace en bloque.
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("button[data-confirmar]"); if (!b) return;
    var n = marcadas(b.form).length;
    if (b.form && b.form.hasAttribute("data-marcar") && !n) { e.preventDefault(); decir("Marque al menos una de la lista.", "bad"); return; }
    if (!window.confirm(b.dataset.confirmar.replace("{n}", n))) e.preventDefault();
  }, true);

  // ── Marcar varios ─────────────────────────────────────────────────
  function casillas(f) { return f ? Array.prototype.filter.call(f.elements, function (x) { return x.type === "checkbox" && x.name; }) : []; }
  function marcadas(f) { return casillas(f).filter(function (x) { return x.checked; }); }
  function contarMarcadas(f) {
    var todas = casillas(f), n = marcadas(f).length;
    f.querySelectorAll("[data-marcadas]").forEach(function (x) { x.textContent = n; });
    f.classList.toggle("hay-marcadas", n > 0);
    f.querySelectorAll("button[data-confirmar],button[data-con-marcadas]").forEach(function (b) { b.disabled = n === 0; });
    var t = document.querySelector('[data-marcar-todas][form="' + f.id + '"]') || f.querySelector("[data-marcar-todas]");
    if (t) { t.checked = n > 0 && n === todas.length; t.indeterminate = n > 0 && n < todas.length; }
  }
  document.addEventListener("change", function (e) {
    var t = e.target, f = t && t.form; if (!f || !f.hasAttribute("data-marcar")) return;
    if (t.hasAttribute("data-marcar-todas")) casillas(f).forEach(function (x) { x.checked = t.checked; });
    contarMarcadas(f);
  });

  // ── La fila entera abre lo suyo ───────────────────────────────────
  document.addEventListener("click", function (e) {
    var t = e.target; if (!t.closest || e.defaultPrevented || e.button) return;
    var tr = t.closest(".tabla tbody tr"); if (!tr) return;
    if (t.closest("a,button,input,select,textarea,label,summary,form")) return;
    if (String(window.getSelection())) return;
    var a = tr.querySelector("td a[href]"); if (!a) return;
    if (e.ctrlKey || e.metaKey) window.open(a.href, "_blank", "noopener"); else a.click();
  });

  // ── La página viene en camino desde que el ratón pasa por encima ──
  var traidas = {}, reloj = null;
  function sePuedeTraer(a) {
    if (!a || !a.href || a.target || a.hasAttribute("download") || a.origin !== location.origin) return false;
    if (a.closest('[hx-boost="false"],[data-hx-boost="false"]') || a.getAttribute("href").charAt(0) === "#") return false;
    if (a.pathname + a.search === location.pathname + location.search) return false;
    var red = navigator.connection; return !(red && red.saveData);
  }
  function traer(a) {
    if (!sePuedeTraer(a)) return;
    var u = a.href.split("#")[0], ahora = Date.now();
    if (traidas[u] && ahora - traidas[u] < 5000) return;
    traidas[u] = ahora;
    fetch(u, { credentials: "same-origin", cache: "reload", headers: { "HX-Request": "true", "HX-Boosted": "true", "HX-Preloaded": "true" } }).catch(function () {});
  }
  function enlaceDe(t) {
    if (!t || !t.closest) return null;
    return t.closest("a[href]") || (t.closest(".tabla tbody tr") || { querySelector: function () { return null; } }).querySelector("td a[href]");
  }
  document.addEventListener("mouseover", function (e) {
    clearTimeout(reloj); var a = enlaceDe(e.target); if (a) reloj = setTimeout(function () { traer(a); }, 65);
  });
  // En el teléfono: al apoyar el dedo, salvo que sea para deslizar la lista.
  document.addEventListener("touchstart", function (e) { clearTimeout(reloj); var a = enlaceDe(e.target); if (a) reloj = setTimeout(function () { traer(a); }, 90); }, { passive: true });
  document.addEventListener("touchmove", function () { clearTimeout(reloj); }, { passive: true });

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

  // ── Ayuda: sabe en qué pantalla está ─────────────────────────────
  function abrirAyudante() {
    var capa = $("#ayudante"); if (!capa || !window.htmx) return;
    ultimoFoco = document.activeElement;
    capa.hidden = false;
    var hilo = ""; try { hilo = sessionStorage.getItem("ayuda-hilo") || ""; } catch (x) { /* sin memoria */ }
    htmx.ajax("GET", "/ayudante?ruta=" + encodeURIComponent(location.pathname + location.search) + "&hilo=" + encodeURIComponent(hilo), { target: "#ayudante-res", swap: "innerHTML" })
      .then(function () { var t = $("#ayuda-texto"); if (t && !capa.hidden) t.focus(); });
  }
  function cerrarAyudante() {
    var capa = $("#ayudante"); if (!capa || capa.hidden) return;
    capa.hidden = true;
    if (ultimoFoco && ultimoFoco.focus) ultimoFoco.focus();
  }
  document.addEventListener("htmx:afterRequest", function (e) {
    var f = e.detail.elt; if (!f || !f.matches || !f.matches("[data-ayuda-form]") || !e.detail.successful) return;
    var hilo = e.detail.xhr.getResponseHeader("X-Ayuda-Hilo");
    if (hilo) { $("[data-ayuda-id]", f).value = hilo; try { sessionStorage.setItem("ayuda-hilo", hilo); } catch (x) { /* sin memoria */ } }
    var t = $("#ayuda-texto"); if (t) { t.value = ""; t.focus(); }
    var u = $("#ayuda-hilo"); if (u && u.lastElementChild) u.lastElementChild.scrollIntoView({ block: "nearest" });
  });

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
    if (t.closest("[data-abrir-ayudante]")) { e.preventDefault(); cerrarCajon(); abrirAyudante(); return; }
    if (t.closest("[data-cerrar-ayudante]") || t === $("#ayudante")) { cerrarAyudante(); return; }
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
    if (mod && (e.key === "j" || e.key === "J")) { e.preventDefault(); abrirAyudante(); return; }
    if (e.key === "Escape") { cerrarPaleta(); cerrarCajon(); cerrarAyudante(); return; }
    atrapar(e, $("#cajon")); atrapar(e, $("#ayudante"));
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

  // ── Teclado: N crea lo de esta pantalla, / busca, las flechas recorren la lista y Enter abre ──
  document.addEventListener("keydown", function (e) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    var t = e.target, capa = $("#paleta"), cajon = $("#cajon");
    if (t.closest && t.closest("input,textarea,select,[contenteditable],dialog,audio,video")) return;
    if ((capa && !capa.hidden) || (cajon && !cajon.hidden) || $("#ayudante:not([hidden])") || $("dialog[open]")) return;
    var visible = function (x) { return x.offsetParent !== null; };
    var todos = function (sel) { return Array.prototype.filter.call(document.querySelectorAll(sel), visible); };
    if ((e.key === "n" || e.key === "N") && !e.repeat) {
      var a = todos('#contenido a.btn[href*="/nuev"]')[0] || $('.lateral a[href="/facturas/nueva"]');
      if (a) { e.preventDefault(); a.click(); }
      return;
    }
    if (e.key === "/") {
      var b = todos('#contenido form[role="search"] input:not([type="hidden"])')[0];
      e.preventDefault(); if (b) { b.focus(); b.select(); } else abrirPaleta();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" || $("[data-lado].abierta")) return;
    var filas = todos("#contenido tbody a.fila-enlace, #contenido .para-hoy a.btn"); if (!filas.length) return;
    var i = filas.indexOf(document.activeElement);
    if (i < 0 && e.key === "ArrowUp") return;
    var s = filas[e.key === "ArrowDown" ? i + 1 : i - 1]; if (!s) return;
    e.preventDefault(); s.focus(); s.scrollIntoView({ block: "nearest" });
  });

  // ── Modo fácil: «Más opciones» enseña lo avanzado de su zona ──────
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-ver-avz]"); if (!b) return;
    var z = b.closest("[data-avz-zona]") || b.closest("form") || b.closest("section") || $("#contenido");
    var abierto = z.classList.toggle("ver-avz");
    b.setAttribute("aria-expanded", abierto ? "true" : "false");
    var t = $("[data-txt]", b); if (t) { if (!b.dataset.cerrado) b.dataset.cerrado = t.textContent; t.textContent = abierto ? "Menos opciones" : b.dataset.cerrado; }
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
      div.innerHTML = plantilla.innerHTML.replace(/-999(["-])/g, "-" + n + "$1");
      var nueva = div.firstElementChild; filas.appendChild(nueva);
      var sel = nueva.querySelector("select,input:not([type=hidden])"); if (sel) sel.focus();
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

  // ── Buscador que se abre al escribir (cliente, producto) ──
  // Las opciones las pinta el servidor; aquí solo se piden, se recorren y se escogen.
  var comboReloj, comboPide;
  function cajaDe(t) { return t && t.closest ? t.closest("[data-combo]") : null; }
  function entrada(c) { return $("input[role=combobox]", c); }
  function cerrarCombo(c) {
    clearTimeout(comboReloj); if (comboPide) { comboPide.abort(); comboPide = null; }
    var l = $("[role=listbox]", c); l.hidden = true; l.innerHTML = ""; entrada(c).setAttribute("aria-expanded", "false"); entrada(c).removeAttribute("aria-activedescendant");
  }
  function pedirCombo(c) {
    var i = entrada(c), l = $("[role=listbox]", c), f = i.form;
    var u = c.dataset.combo + "?q=" + encodeURIComponent(i.value.trim());
    if (c.dataset.con && f && f.elements[c.dataset.con]) u += "&" + c.dataset.con + "=" + encodeURIComponent(f.elements[c.dataset.con].value);
    if (comboPide) comboPide.abort();
    var pide = comboPide = new AbortController();
    fetch(u, { credentials: "same-origin", headers: { "HX-Request": "true" }, signal: pide.signal })
      .then(function (r) { if (!r.ok) throw 0; return r.text(); })
      .then(function (t) {
        if (pide !== comboPide || document.activeElement !== i) return;
        l.innerHTML = t; var hay = l.children.length > 0; l.hidden = !hay; i.setAttribute("aria-expanded", String(hay));
        l.querySelectorAll("[role=option]").forEach(function (o, n) { o.id = l.id + "-" + n; o.tabIndex = -1; });
        if (i.value.trim()) marcarOpcion(c, 0);
      }).catch(function () {});
  }
  function marcarOpcion(c, n) {
    var os = c.querySelectorAll("[role=option]"); if (!os.length) return;
    n = (n + os.length) % os.length;
    os.forEach(function (o, k) { o.setAttribute("aria-selected", String(k === n)); });
    os[n].scrollIntoView({ block: "nearest" }); entrada(c).setAttribute("aria-activedescendant", os[n].id);
  }
  function camposNuevo(f, si) {
    var d = f && $("[data-nuevo-campos]", f), e = f && $("[data-es-nuevo]", f);
    if (d) d.hidden = !si; if (e) e.value = si ? "1" : "";
  }
  function escogerOpcion(c, o) {
    var i = entrada(c), f = i.form, esNuevo = o.hasAttribute("data-nuevo");
    i.value = o.dataset.texto || ""; $("[data-escogido]", c).value = o.dataset.id || "";
    cerrarCombo(c);
    if (c.dataset.combo.indexOf("clientes") > 0) {
      camposNuevo(f, esNuevo);
      var sig = esNuevo ? $("[data-nuevo-campos] input", f) : $("input[name=l_descripcion]", f);
      if (sig) sig.focus();
    }
    var fila = c.closest("[data-linea]");
    if (fila) {
      var p = $("[data-monto]", fila);
      p.dataset.sin = o.dataset.sin || ""; p.dataset.mas = o.dataset.mas || ""; ponerPrecio(p);
      var q = $("input[name=l_cantidad]", fila); if (q && !q.value) q.value = "1";
      var im = $("[data-impuesto]", fila), ex = $("[data-exento]", fila); if (im) im.value = ""; if (ex) ex.remove();
      p.focus(); p.select();
    }
    previa(f);
  }
  function modoItbms(f) { var r = f && $("input[name=itbms]:checked", f); return r ? r.value : "mas"; }
  function ponerPrecio(p) { var v = modoItbms(p.form) === "incluido" ? p.dataset.mas : p.dataset.sin; if (v) p.value = v; }
  document.addEventListener("focusin", function (e) { var c = cajaDe(e.target); if (c && e.target === entrada(c) && !$("[data-escogido]", c).value) { clearTimeout(comboReloj); pedirCombo(c); } });
  document.addEventListener("focusout", function (e) { var c = cajaDe(e.target); if (c) setTimeout(function () { if (!c.contains(document.activeElement)) cerrarCombo(c); }, 120); });
  document.addEventListener("mousedown", function (e) { if (e.target.closest && e.target.closest("[data-combo] [role=option]")) e.preventDefault(); });
  document.addEventListener("click", function (e) { var o = e.target.closest && e.target.closest("[data-combo] [role=option]"); if (o) escogerOpcion(cajaDe(o), o); });
  document.addEventListener("input", function (e) {
    var t = e.target, c = cajaDe(t);
    if (c && t === entrada(c)) {
      $("[data-escogido]", c).value = "";
      if (c.dataset.combo.indexOf("clientes") > 0) camposNuevo(t.form, false);
      clearTimeout(comboReloj); comboReloj = setTimeout(function () { pedirCombo(c); }, 120);
    }
    if (t && t.hasAttribute && t.hasAttribute("data-monto")) { t.dataset.sin = ""; t.dataset.mas = ""; }
    if (t && t.form) previa(t.form);
  });
  document.addEventListener("keydown", function (e) {
    var c = cajaDe(e.target); if (!c || e.target !== entrada(c)) return;
    var l = $("[role=listbox]", c), os = Array.prototype.slice.call(c.querySelectorAll("[role=option]"));
    var en = os.findIndex(function (o) { return o.getAttribute("aria-selected") === "true"; });
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (l.hidden) pedirCombo(c); else marcarOpcion(c, en < 0 ? (e.key === "ArrowDown" ? 0 : -1) : en + (e.key === "ArrowDown" ? 1 : -1)); }
    else if (e.key === "Enter") { e.preventDefault(); if (!l.hidden && en >= 0) escogerOpcion(c, os[en]); }
    else if (e.key === "Escape" && !l.hidden) { e.preventDefault(); e.stopPropagation(); cerrarCombo(c); }
  });

  // ── La factura se dibuja mientras se escribe (las cuentas, en el servidor) ──
  var previaReloj, previaPide;
  function previa(f) {
    if (!f || !f.dataset || !f.dataset.previa) return;
    clearTimeout(previaReloj);
    previaReloj = setTimeout(function () {
      if (previaPide) previaPide.abort();
      var pide = previaPide = new AbortController();
      fetch(f.dataset.previa, { method: "POST", body: new URLSearchParams(new FormData(f)), credentials: "same-origin", headers: { "HX-Request": "true" }, signal: pide.signal })
        .then(function (r) { if (!r.ok) throw 0; return r.text(); })
        .then(function (t) {
          var d = $("[data-previa-doc]"); if (pide !== previaPide || !d) return;
          d.innerHTML = t; var n = $("[data-total]", d);
          document.querySelectorAll("[data-total-rapido]").forEach(function (x) { if (n) x.textContent = n.dataset.total; });
        }).catch(function () {});
    }, 220);
  }
  document.addEventListener("change", function (e) {
    var t = e.target; if (!t || !t.form || !t.form.dataset || !t.form.dataset.previa) return;
    if (t.name === "itbms") t.form.querySelectorAll("[data-monto]").forEach(ponerPrecio);
    previa(t.form);
  });
  document.addEventListener("click", function (e) { var b = e.target.closest && e.target.closest("[data-quitar]"); if (b) previa($("form[data-previa]")); });

  // ── Subir un archivo: se arrastra, se pega o se escoge, y dice cuál es ──
  document.addEventListener("change", function (e) {
    var z = e.target.closest && e.target.closest("[data-zona]"); if (!z || e.target.type !== "file") return;
    var a = e.target.files && e.target.files[0]; if (a) { $("[data-zona-nombre]", z).textContent = a.name; z.classList.add("lista"); }
  });
  ["dragenter", "dragover", "dragleave", "drop"].forEach(function (k) {
    document.addEventListener(k, function (e) {
      var z = e.target.closest && e.target.closest("[data-zona]"); if (!z) return;
      z.classList.toggle("encima", k === "dragenter" || k === "dragover");
    });
  });
  document.addEventListener("paste", function (e) {
    var z = $("[data-zona] input[type=file]"), a = e.clipboardData && e.clipboardData.files;
    if (!z || !a || !a.length) return;
    e.preventDefault(); z.files = a; z.dispatchEvent(new Event("change", { bubbles: true }));
  });

  // ── Pantalla ancha: la lista a la izquierda y lo escogido a la derecha ──
  var ladoPide;
  function cerrarLado(l) {
    if (ladoPide) { ladoPide.abort(); ladoPide = null; }
    var p = $(".lado", l); if (p) p.remove(); l.classList.remove("abierta");
    l.querySelectorAll("tr[aria-selected]").forEach(function (x) { x.removeAttribute("aria-selected"); });
  }
  function abrirLado(l, tr, url) {
    var p = $(".lado", l);
    if (!p) { p = document.createElement("aside"); p.className = "lado"; p.setAttribute("aria-label", "Lo que escogió"); l.appendChild(p); }
    l.classList.add("abierta"); l.querySelectorAll("tr[aria-selected]").forEach(function (x) { x.removeAttribute("aria-selected"); });
    tr.setAttribute("aria-selected", "true"); p.setAttribute("aria-busy", "true");
    if (ladoPide) ladoPide.abort(); var pide = ladoPide = new AbortController();
    fetch(url, { credentials: "same-origin", headers: { "HX-Request": "true" }, signal: pide.signal })
      .then(function (r) { if (!r.ok) throw 0; return r.text(); })
      .then(function (t) {
        if (pide !== ladoPide) return;
        var d = new DOMParser().parseFromString(t, "text/html"), c = d.querySelector("#contenido"); if (!c) throw 0;
        p.innerHTML = '<div class="lado-barra"><a class="btn" data-lado-completa>Abrir completa</a><button type="button" class="btn" data-lado-cerrar>Cerrar</button></div>';
        $("[data-lado-completa]", p).href = url;
        var cuerpo = document.createElement("div"); cuerpo.className = "lado-cuerpo"; cuerpo.innerHTML = c.innerHTML;
        cuerpo.querySelectorAll("[id=varias],[id=pie-varias]").forEach(function (x) { x.removeAttribute("id"); });
        p.appendChild(cuerpo); p.removeAttribute("aria-busy"); p.scrollTop = 0; if (window.htmx) htmx.process(p);
      }).catch(function (x) { if (!x || x.name !== "AbortError") location.href = url; });
  }
  document.addEventListener("click", function (e) {
    var t = e.target; if (!t.closest) return;
    if (t.closest("[data-lado-cerrar]")) { cerrarLado(t.closest("[data-lado]")); return; }
    var l = t.closest("[data-lado]"), tr = l && t.closest("tbody tr");
    if (!tr || t.closest(".lado") || e.ctrlKey || e.metaKey || e.shiftKey || e.button || !window.matchMedia("(min-width: 1200px)").matches) return;
    if (t.closest("input,label,button,form,select")) return;
    var a = tr.querySelector("a.fila-enlace"); if (!a || (t.closest("a") && t.closest("a") !== a)) return;
    e.preventDefault(); e.stopPropagation();
    if (tr.getAttribute("aria-selected") === "true") cerrarLado(l); else abrirLado(l, tr, a.href);
  }, true);
  document.addEventListener("keydown", function (e) {
    var l = $("[data-lado].abierta"); if (!l || e.target.closest("input,textarea,select,dialog")) return;
    if (e.key === "Escape") { cerrarLado(l); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    var tr = $("tr[aria-selected]", l), s = tr && (e.key === "ArrowDown" ? tr.nextElementSibling : tr.previousElementSibling), a = s && s.querySelector("a.fila-enlace");
    if (a) { e.preventDefault(); s.scrollIntoView({ block: "nearest" }); abrirLado(l, s, a.href); }
  });

  // ── Copiar lo que hay en otro sitio de la página ──
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-copiar]"); if (!b) return;
    var de = $(b.dataset.copiar); if (!de) return;
    function listo() { var t = b.innerHTML; b.textContent = "Copiado"; setTimeout(function () { b.innerHTML = t; }, 1600); }
    function aMano() { var s = getSelection(), r = document.createRange(); r.selectNodeContents(de); s.removeAllRanges(); s.addRange(r); if (document.execCommand("copy")) listo(); }
    if (navigator.clipboard) navigator.clipboard.writeText(de.textContent).then(listo, aMano); else aMano();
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

  /* Teléfono: celdas vacías fuera, filtro activo a la vista y lo secundario de la barra detrás de «Más». */
  function ordenarListas() {
    document.querySelectorAll(".tablecards td").forEach(function (td) {
      var t = td.textContent.trim();
      if ((t === "" || t === "—") && !td.querySelector("input,button,a,svg,img")) td.classList.add("tc-vacio");
    });
    document.querySelectorAll(".chips [aria-current='true'], .chips [aria-current='page'], .chips [aria-pressed='true']").forEach(function (c) {
      var f = c.closest(".chips"); if (f && f.scrollWidth > f.clientWidth) f.scrollLeft = Math.max(0, c.offsetLeft - f.offsetLeft - 14);
    });
    document.querySelectorAll(".barra-lista").forEach(function (b) {
      if (b.querySelector("[data-mas-barra]")) return;
      if (b.tagName === "FORM") return;
      var sec = [].filter.call(b.children, function (x) { return x.matches("a.btn:not(.btn-primario), .chips, [data-sec]"); });
      if (!sec.length) return;
      sec.forEach(function (x) { x.classList.add("tc-sec"); });
      var m = document.createElement("button");
      m.type = "button"; m.className = "btn btn-icono m-only"; m.setAttribute("data-mas-barra", ""); m.setAttribute("aria-expanded", "false"); m.setAttribute("aria-label", "Más acciones"); m.title = "Más acciones";
      m.innerHTML = '<svg class="ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>';
      var f = b.querySelector("form"); if (f && f.nextSibling) b.insertBefore(m, f.nextSibling); else b.appendChild(m);
    });
  }
  document.addEventListener("click", function (ev) {
    var m = ev.target.closest && ev.target.closest("[data-mas-barra]"); if (!m) return;
    var ab = m.parentNode.classList.toggle("mas-abierto"); m.setAttribute("aria-expanded", ab ? "true" : "false");
  });
  document.addEventListener("htmx:afterSettle", ordenarListas);
  /* Cada tipo pide solo lo suyo: lo que no aplica se esconde al cambiar el tipo. */
  document.addEventListener("change", function (ev) {
    var s = ev.target; if (!s.matches || !s.matches("select[name='tipo']") || !s.form) return;
    s.form.querySelectorAll("[data-solo-tipo]").forEach(function (x) { x.hidden = x.getAttribute("data-solo-tipo").split(" ").indexOf(s.value) < 0; });
  });
  function alCargar() { ordenarListas(); document.querySelectorAll("form[data-marcar]").forEach(contarMarcadas); aplicarRecoger(); pintarQr(); cerrarCajon(); cerrarPaleta(); }
  document.addEventListener("DOMContentLoaded", alCargar);
  document.addEventListener("htmx:load", function () { document.querySelectorAll("form[data-marcar]").forEach(contarMarcadas); aplicarRecoger(); pintarQr(); });

  // ── Sin conexión: se dice, y se sigue intentando solo ──
  function conexion(hay) { var f = $("#sin-conexion"); if (f) f.hidden = hay; }
  window.addEventListener("offline", function () { conexion(false); });
  window.addEventListener("online", function () { conexion(true); document.querySelectorAll("[data-vivo]").forEach(function (el) { htmx.trigger(el, "vivo"); }); });

  // ── En vivo (bandeja y chat abierto): se refrescan solos sin perder el lugar ──
  var chatAbajo = true, chatPos = 0, chatNuevo = false, chatUltimo = "", chatDe = "", listaPos = 0;
  function ultimoMensaje(t) { var u = t.querySelectorAll("[data-msj]"); return u.length ? u[u.length - 1].dataset.msj : ""; }
  function alFinal() { var t = $("#chat"), b = $("#chat-nuevo"); if (t) t.scrollTop = t.scrollHeight; if (b) b.hidden = true; chatAbajo = true; }
  /** Al abrir una conversación: abajo del todo, y la lista donde iba. */
  function abrirChat() {
    var l = $("#bandeja"); if (l && !l.dataset.puesta) { l.dataset.puesta = "1"; if (listaPos) l.scrollTop = listaPos; }
    var t = $("#chat"); if (!t) { chatDe = ""; return; }
    if (chatNuevo || (chatDe === t.dataset.conv && t.dataset.puesto)) return;
    t.dataset.puesto = "1"; chatDe = t.dataset.conv; chatUltimo = ultimoMensaje(t); alFinal(); crecer($("#f-texto"));
  }
  document.addEventListener("scroll", function (e) {
    var t = e.target; if (!t || !t.id) return;
    if (t.id === "bandeja") listaPos = t.scrollTop;
    if (t.id !== "chat") return;
    chatAbajo = t.scrollHeight - t.scrollTop - t.clientHeight < 80;
    if (chatAbajo) { var b = $("#chat-nuevo"); if (b) b.hidden = true; }
  }, true);
  // Una foto que termina de cargar empuja el chat: si estaba abajo, sigue abajo.
  document.addEventListener("load", function (e) { if (chatAbajo && e.target.closest && e.target.closest("#chat")) alFinal(); }, true);
  document.addEventListener("click", function (e) {
    var t = e.target.closest ? e.target : null; if (!t) return;
    if (t.closest("#chat-nuevo")) return alFinal();
    if (t.closest("[data-ver-cliente]")) { var g = $(".chat3"); if (g) g.classList.toggle("con-cliente"); return; }
    var r = t.closest("[data-rapida]");
    if (r) {
      var x = $("#f-texto"); if (!x) return;
      x.value = (x.value.trim() ? x.value.replace(/\s*$/, " ") : "") + r.dataset.rapida; crecer(x); x.focus();
    }
  });

  // ── Escribir en el chat: Enter envía y el mensaje se ve de una vez ──
  function crecer(x) { if (!x) return; x.style.height = "auto"; x.style.height = Math.min(x.scrollHeight + 2, 180) + "px"; }
  document.addEventListener("input", function (e) { if (e.target && e.target.id === "f-texto") crecer(e.target); });
  document.addEventListener("keydown", function (e) {
    var x = e.target; if (!x || x.id !== "f-texto" || e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    // En el teléfono, Enter baja de línea y se envía con el botón, como en WhatsApp.
    if (!window.matchMedia("(pointer: fine)").matches) return;
    e.preventDefault(); if (x.value.trim()) x.form.requestSubmit();
  });
  var enviando = "";
  function mandarEnChat(f) {
    var x = f.querySelector("textarea"), t = $("#chat"); if (!x || !t) return;
    enviando = x.value;
    var d = document.createElement("div"); d.className = "msj msj-persona msj-saliendo";
    var p = document.createElement("p"); p.textContent = enviando.trim();
    var m = document.createElement("div"); m.className = "meta"; m.textContent = "enviando…";
    d.appendChild(p); d.appendChild(m); t.appendChild(d);
    x.value = ""; crecer(x); alFinal();
  }
  function devolverAlRedactor(f, porque) {
    document.querySelectorAll(".msj-saliendo").forEach(function (m) { m.remove(); });
    var x = f.querySelector("textarea"); if (x) { x.value = enviando + (x.value ? "\n" + x.value : ""); crecer(x); }
    if (porque) decir(porque, "bad");
  }

  // ── Mensajes sin leer: número en la pestaña, sonido y aviso ──
  var titulo = "", sinLeer = 0, vistoEn = null, relojNov = null;
  function guardado(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (_) {} return null; }
  function pintarSinLeer() {
    var limpio = document.title.replace(/^\(\d+\) /, "");
    if (limpio !== titulo) titulo = limpio;
    document.title = (sinLeer ? "(" + sinLeer + ") " : "") + titulo;
    document.querySelectorAll("[data-sin-leer]").forEach(function (b) { b.hidden = !sinLeer; b.textContent = sinLeer || ""; b.setAttribute("aria-label", sinLeer + " sin leer"); });
    if (navigator.setAppBadge) { (sinLeer ? navigator.setAppBadge(sinLeer) : navigator.clearAppBadge()).catch(function () {}); }
  }
  var audio = null;
  function sonar() {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === "suspended") audio.resume();
      [[880, 0], [1175, 0.13]].forEach(function (n) {
        var o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + n[1];
        o.frequency.value = n[0]; o.type = "sine"; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.2, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
        o.connect(g); g.connect(audio.destination); o.start(t); o.stop(t + 0.26);
      });
    } catch (_) {}
  }
  function avisarNuevo(u) {
    var aqui = !document.hidden && $("#chat") && $("#chat").dataset.conv === u.id;
    if (aqui || guardado("os-avisos") !== "1") return;
    sonar();
    // Con los avisos del teléfono encendidos, el aviso lo pone sw.js: aquí solo suena.
    if (guardado("os-push") === "1" || !document.hidden || !("Notification" in window) || Notification.permission !== "granted") return;
    var o = { body: u.texto, tag: "conv-" + u.id, icon: "/icono-192.png", data: { url: "/conversaciones/" + u.id } };
    if (navigator.serviceWorker) navigator.serviceWorker.ready.then(function (r) { return r.showNotification(u.nombre, o); }).catch(function () {});
  }
  function novedades() {
    clearTimeout(relojNov); if (!document.body || !document.body.hasAttribute("data-chat")) return;
    relojNov = setTimeout(novedades, document.hidden ? 30000 : 15000);
    fetch("/conversaciones/novedades", { credentials: "same-origin", redirect: "manual", headers: { "X-Vivo": "1", accept: "application/json" } })
      .then(function (r) { if (!r.ok || (r.headers.get("content-type") || "").indexOf("json") < 0) throw 0; return r.json(); })
      .then(function (d) {
        sinLeer = d.sin_leer || 0; pintarSinLeer();
        var en = d.ultima ? d.ultima.en : 0, antes = Number(guardado("os-ultimo-mensaje") || 0);
        if (en > antes) guardado("os-ultimo-mensaje", String(en));
        if (vistoEn !== null && en > vistoEn && en > antes) avisarNuevo(d.ultima);
        vistoEn = Math.max(vistoEn || 0, en);
      }).catch(function () {});
  }
  function pintarAvisos() {
    var si = guardado("os-avisos") === "1";
    document.querySelectorAll("[data-avisos]").forEach(function (b) { b.setAttribute("aria-pressed", si); var s = b.querySelector("span"); if (s) s.textContent = si ? "Avisos encendidos" : "Avisarme aquí"; });
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-avisos]"); if (!b) return;
    var si = guardado("os-avisos") !== "1"; guardado("os-avisos", si ? "1" : "0"); pintarAvisos();
    if (!si) { apagarPush(); return decir("Avisos apagados en este equipo."); }
    sonar();
    var iphone = /iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone;
    if (!("Notification" in window)) return decir(iphone ? "Le suena con el sistema abierto. Para que suene cerrado, instálelo: Compartir › Agregar a inicio." : "Le va a sonar cuando escriban. Este navegador no muestra avisos.");
    Notification.requestPermission().then(function (p) {
      if (p !== "granted") return decir("Le va a sonar, pero el navegador no dejó mostrar avisos. Puede permitirlos en el candado, junto a la dirección.");
      return encenderPush().then(function (ok) { decir(ok ? "Listo: le avisa aunque el sistema esté cerrado." : "Listo: suena y sale un aviso mientras el sistema esté abierto."); });
    });
  });

  // ── Avisos aunque el sistema esté cerrado (web push) ──
  function bytes(s) { var b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)); return Uint8Array.from(b, function (x) { return x.charCodeAt(0); }); }
  function mandarForma(url, datos, sigue) {
    return fetch(url, { method: "POST", credentials: "same-origin", redirect: "manual", keepalive: !!sigue, headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Vivo": "1" }, body: new URLSearchParams(datos).toString() });
  }
  function encenderPush() {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return Promise.resolve(false);
    return Promise.all([navigator.serviceWorker.ready, fetch("/avisos/llave", { credentials: "same-origin", redirect: "manual", headers: { "X-Vivo": "1" } }).then(function (r) { if (!r.ok) throw 0; return r.json(); })]).then(function (x) {
      var pm = x[0].pushManager, llave = bytes(x[1].publica);
      return pm.getSubscription().then(function (s) {
        var igual = s && s.options.applicationServerKey && new Uint8Array(s.options.applicationServerKey).join() === llave.join();
        if (igual) return s;
        return (s ? s.unsubscribe() : Promise.resolve()).then(function () { return pm.subscribe({ userVisibleOnly: true, applicationServerKey: llave }); });
      });
    }).then(function (s) {
      var j = s.toJSON();
      return mandarForma("/avisos/equipo", { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth });
    }).then(function (r) { var ok = r.ok && r.type !== "opaqueredirect"; guardado("os-push", ok ? "1" : "0"); return ok; }).catch(function () { guardado("os-push", "0"); return false; });
  }
  function apagarPush(sigue) {
    guardado("os-push", "0"); if (!("serviceWorker" in navigator)) return Promise.resolve();
    return navigator.serviceWorker.getRegistration().then(function (r) { return r && r.pushManager ? r.pushManager.getSubscription() : null; }).then(function (s) {
      if (s) return mandarForma("/avisos/equipo/quitar", { endpoint: s.endpoint }, sigue);
    }).catch(function () {});
  }
  // Una vez por visita se confirma que sigue anotado a nombre de quien entró.
  function repasarPush() {
    if (!document.querySelector(".app") || guardado("os-avisos") !== "1" || !("Notification" in window) || Notification.permission !== "granted") return;
    try { if (sessionStorage.getItem("os-push-visto")) return; sessionStorage.setItem("os-push-visto", "1"); } catch (_) {}
    encenderPush();
  }
  // Al cerrar sesión, este equipo deja de mostrar lo de los clientes.
  document.addEventListener("submit", function (e) {
    var f = e.target; if (!f || f.getAttribute("action") !== "/salir" || guardado("os-push") !== "1") return;
    e.preventDefault(); try { sessionStorage.removeItem("os-push-visto"); } catch (_) {}
    var ya = false, salir = function () { if (!ya) { ya = true; f.submit(); } };
    apagarPush(true).then(salir); setTimeout(salir, 1500);
  }, true);

  // ── Instalar como aplicación ──
  var instalar = null;
  function pintarInstalar() { document.querySelectorAll("[data-instalar]").forEach(function (b) { b.hidden = !instalar; }); }
  window.addEventListener("beforeinstallprompt", function (e) { e.preventDefault(); instalar = e; pintarInstalar(); });
  window.addEventListener("appinstalled", function () { instalar = null; pintarInstalar(); });
  document.addEventListener("click", function (e) {
    if (!instalar || !e.target.closest || !e.target.closest("[data-instalar]")) return;
    instalar.prompt(); instalar = null; pintarInstalar();
  });
  if ("serviceWorker" in navigator) window.addEventListener("load", function () { navigator.serviceWorker.register("/sw.js").catch(function () {}); });

  function pintarChat() { abrirChat(); pintarAvisos(); pintarInstalar(); pintarSinLeer(); }
  document.addEventListener("DOMContentLoaded", function () { pintarChat(); novedades(); repasarPush(); });
  document.addEventListener("htmx:load", pintarChat);
  document.addEventListener("htmx:beforeSwap", function (e) {
    var t = e.detail.target;
    if (!t || t.id !== "chat" || !e.detail.shouldSwap) return;
    chatAbajo = t.scrollHeight - t.scrollTop - t.clientHeight < 80;
    chatPos = t.scrollTop; chatNuevo = true; chatUltimo = ultimoMensaje(t);
  });
  document.addEventListener("htmx:afterSettle", function () {
    if (!chatNuevo) return; chatNuevo = false;
    var t = $("#chat"); if (!t) return;
    t.dataset.puesto = "1";
    if (chatAbajo) return alFinal();
    t.scrollTop = chatPos;
    var b = $("#chat-nuevo"); if (b && ultimoMensaje(t) !== chatUltimo) b.hidden = false;
  });
  // Al volver a la pestaña no espera al próximo turno.
  document.addEventListener("visibilitychange", function () {
    if (document.hidden || !window.htmx) return;
    document.querySelectorAll("[data-vivo]").forEach(function (el) { htmx.trigger(el, "vivo"); });
    novedades();
  });

  // htmx: los 422 (formulario con errores) y 4xx/5xx también se muestran.
  document.addEventListener("htmx:beforeSwap", function (e) {
    var s = e.detail.xhr && e.detail.xhr.status;
    // Lo que se refresca solo nunca pinta un error encima de lo que ya se ve.
    var elt = e.detail.elt || (e.detail.requestConfig && e.detail.requestConfig.elt);
    if (elt && elt.hasAttribute && (elt.hasAttribute("data-vivo") || (e.detail.target && e.detail.target.id === "chat"))) { if (s !== 200) e.detail.shouldSwap = false; return; }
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
