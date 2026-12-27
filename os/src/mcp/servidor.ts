import { base64DeBytes, separarAdjunto, type Adjunto } from "../nucleo/adjuntos";
import { z } from "zod";
import type { Env } from "../env";
import type { EmpresaRegistrada } from "../plataforma/empresas.gen";
import { buscarEmpresa, recursosDe } from "../plataforma/tenencia";
import { uno, correr } from "../nucleo/db";
import { sha256 } from "../seguridad/cripto";
import { registrarAcceso } from "../seguridad/acceso";
import type { Ctx, Usuario } from "../nucleo/contexto";
import { leerEmpresa } from "../nucleo/empresa";
import { anotar } from "../nucleo/bitacora";
import { accionesPara, buscarAccion, ejecutarAccion } from "../acciones/ejecutar";
import { esSensible, nombreMcp } from "../acciones/registro";
import { CATALOGO } from "../acciones/catalogo";
import { decir, loQueVende } from "../nucleo/giro";

/**
 * El servidor MCP de cada empresa.
 *
 *   https://<empresa>crm.juancitoads.com/mcp     (por su dominio)
 *   https://juancitoads-os…workers.dev/mcp       (la llave dice de qué empresa es)
 *
 * JSON-RPC 2.0 por POST (transporte "Streamable HTTP" contestando con JSON
 * plano, que el protocolo permite cuando no hay nada que transmitir).
 *
 * Las herramientas SON las acciones del catálogo: las mismas que usa el panel,
 * filtradas por el rol del dueño de la llave y por los módulos encendidos.
 * Lo sensible no se ejecuta aquí: queda por confirmar y se devuelve como NO
 * hecho (isError), para que el modelo del otro lado no crea que ya está.
 * Toda llamada queda en la bitácora con quién la pidió.
 */
const VERSIONES = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
const ERR = { parse: -32700, invalida: -32600, metodo: -32601, params: -32602 } as const;

const json = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { "content-type": "application/json; charset=utf-8" } });
const ok = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const err = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
const texto = (t: string) => ({ type: "text", text: t });

/** Un archivo como lo pide MCP: las fotos y los audios en lo suyo; lo demás, como recurso. */
function contenidoDe(a: Adjunto) {
  const data = base64DeBytes(a.datos);
  const tipo = a.tipo.split(";")[0]!.trim();
  if (/^image\/(png|jpeg|gif|webp)$/.test(tipo)) return { type: "image", data, mimeType: tipo };
  if (tipo.startsWith("audio/")) return { type: "audio", data, mimeType: tipo };
  return { type: "resource", resource: { uri: `archivo:///${encodeURIComponent(a.nombre)}`, mimeType: tipo, blob: data } };
}

interface Quien {
  usuario: Usuario;
  empresa: EmpresaRegistrada;
  db: D1Database;
  r2: R2Bucket;
}

/** La llave lleva el slug de la empresa: jos_<slug>_<aleatorio>. */
export function slugDeLlave(llave: string): string | null {
  const m = /^jos_([a-z][a-z0-9-]{1,30})_[A-Za-z0-9_-]{20,}$/.exec(llave);
  return m?.[1] ?? null;
}

async function identificar(req: Request, env: Env, empresaHost: EmpresaRegistrada | null, ahora: number): Promise<Quien | null> {
  const auth = req.headers.get("authorization") ?? "";
  const llave = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim();
  if (!llave) return null;
  const slug = slugDeLlave(llave);
  const empresa = empresaHost ?? buscarEmpresa(slug);
  if (!empresa || (slug && slug !== empresa.slug)) return null;
  const { db, r2 } = recursosDe(env, empresa);
  const f = await uno<{ kid: string; ultimo_uso: number | null; id: string; nombre: string; correo: string; rol: Usuario["rol"] }>(
    db,
    `SELECT k.id AS kid, k.ultimo_uso, u.id, u.nombre, u.correo, u.rol
       FROM claves_api k JOIN usuarios u ON u.id = k.usuario_id
      WHERE k.hash = ? AND k.revocada_en IS NULL AND u.activo = 1 AND (k.vence_en IS NULL OR k.vence_en > ?)`,
    await sha256(llave),
    ahora,
  );
  if (!f) return null;
  if (!f.ultimo_uso || ahora - f.ultimo_uso > 3600_000) {
    await correr(db, "UPDATE claves_api SET ultimo_uso = ? WHERE id = ?", ahora, f.kid);
    await registrarAcceso(db, { evento: "llave_mcp", usuarioId: f.id, correo: f.correo, ip: req.headers.get("cf-connecting-ip"), navegador: req.headers.get("user-agent"), ahora });
  } else if (ahora - f.ultimo_uso > 60_000) {
    await correr(db, "UPDATE claves_api SET ultimo_uso = ? WHERE id = ?", ahora, f.kid);
  }
  return { usuario: { id: f.id, nombre: f.nombre, correo: f.correo, rol: f.rol }, empresa, db, r2 };
}

function resumenArgs(a: unknown): unknown {
  const s = JSON.stringify(a ?? {});
  return s.length > 500 ? `${s.slice(0, 500)}…` : a;
}

/**
 * `metadatos`: la ficha OAuth (RFC 9728) que el 401 le señala a Claude para que
 * ofrezca entrar con la pantalla del sistema. Solo en el dominio propio.
 */
export async function servidorMcp(req: Request, env: Env, empresaHost: EmpresaRegistrada | null, metadatos?: string, despues?: Ctx["despues"]): Promise<Response> {
  const ahora = Date.now();
  const quien = await identificar(req, env, empresaHost, ahora);
  if (!quien) {
    const partes = ['Bearer realm="Juancito Ads OS"'];
    if (metadatos) partes.push(`resource_metadata="${metadatos}"`);
    // Con llave pero vencida o anulada: el conector sabe que debe renovarla.
    if (req.headers.get("authorization")) partes.push('error="invalid_token"');
    return new Response(JSON.stringify({ error: "Falta una llave de MCP válida: conecte Claude con la dirección de MCP o cree una llave en Ajustes › Mi cuenta y llaves." }), {
      status: 401,
      headers: { "content-type": "application/json; charset=utf-8", "www-authenticate": partes.join(", "), "access-control-allow-origin": "*", "access-control-expose-headers": "www-authenticate" },
    });
  }
  if (req.method !== "POST") return json({ error: "Este servidor MCP solo habla por POST." }, 405);

  let m: { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
  try {
    m = (await req.json()) as typeof m;
  } catch {
    return json(err(null, ERR.parse, "El cuerpo no es JSON."), 400);
  }
  if (Array.isArray(m)) return json(err(null, ERR.invalida, "Este servidor no acepta lotes."), 400);
  if (m?.jsonrpc !== "2.0" || typeof m.method !== "string") return json(err(m?.id ?? null, ERR.invalida, "No es un mensaje JSON-RPC 2.0."), 400);

  const ctx: Ctx = {
    env,
    empresa: quien.empresa,
    db: quien.db,
    r2: quien.r2,
    usuario: quien.usuario,
    canal: quien.usuario.rol === "agente" ? "agente" : "mcp",
    ahora,
    origen: new URL(req.url).origin,
    ...(despues ? { despues } : {}),
  };

  switch (m.method) {
    case "initialize": {
      const pedida = (m.params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
      const version = typeof pedida === "string" && (VERSIONES as readonly string[]).includes(pedida) ? pedida : VERSIONES[0];
      const emp = await leerEmpresa(ctx.db);
      return json(
        ok(m.id, {
          protocolVersion: version,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: `juancitoads-os-${quien.empresa.slug}`, title: `Juancito Ads OS · ${emp.nombre || quien.empresa.slug}`, version: env.OS_VERSION ?? "dev" },
          instructions:
            `Sistema de gestión de ${emp.nombre || "esta empresa"} (Juancito Ads OS). Conectado como ${quien.usuario.nombre} (${quien.usuario.rol}). ` +
            "Precios SIN ITBMS y en centavos en los campos numéricos (precio_texto trae el texto). " + decir(emp.modo, "Los datos vivos (precios, existencias) salen siempre de las herramientas, nunca de la memoria. ") + loQueVende(emp.modo) + " " +
            "Lo sensible (precios en bloque, crear usuarios, y en fases siguientes publicar facturas, registrar pagos o escribir a clientes) queda POR CONFIRMAR hasta que una persona lo apruebe: no lo dé por hecho. " +
            "Para saber dónde se hace algo en el panel, use guia_buscar. Hable de usted con los clientes.",
        }),
      );
    }
    case "ping":
      return m.id === undefined ? new Response(null, { status: 202 }) : json(ok(m.id, {}));
    case "notifications/initialized":
    case "notifications/cancelled":
      return new Response(null, { status: 202 });
    case "tools/list": {
      const emp = await leerEmpresa(ctx.db);
      const tools = accionesPara(ctx, emp).map((a) => ({
        name: nombreMcp(a.id),
        title: decir(emp.modo, a.titulo),
        description: decir(emp.modo, a.descripcion) + (esSensible(a, emp) ? " [SENSIBLE: queda por confirmar]" : ""),
        inputSchema: z.toJSONSchema(a.entrada, { io: "input", unrepresentable: "any" }),
        annotations: { readOnlyHint: !a.escribe, destructiveHint: false },
      }));
      return json(ok(m.id, { tools }));
    }
    case "tools/call": {
      const p = (m.params ?? {}) as { name?: unknown; arguments?: unknown };
      if (typeof p.name !== "string") return json(err(m.id, ERR.params, "Falta el nombre de la herramienta."));
      const idAccion = p.name.includes(".") ? p.name : (buscarPorNombreMcp(p.name) ?? p.name);
      const a = buscarAccion(idAccion);
      if (!a) return json(err(m.id, ERR.metodo, `No existe la herramienta ${p.name}.`));
      const emp = await leerEmpresa(ctx.db);
      ctx.leida = emp;
      if (!accionesPara(ctx, emp).some((x) => x.id === a.id)) {
        await anotar(ctx, { entidad: "mcp", accion: `negada:${p.name}`, despues: { args: resumenArgs(p.arguments) } });
        return json(ok(m.id, { content: [texto("No puede usar esta herramienta: su rol no lo permite, el módulo está apagado o solo se hace desde el panel.")], isError: true }));
      }
      const r = await ejecutarAccion(ctx, a.id, p.arguments ?? {});
      await anotar(ctx, {
        entidad: "mcp",
        accion: p.name,
        despues: { args: resumenArgs(p.arguments), resultado: r.ok ? ("porConfirmar" in r ? "por confirmar" : "hecho") : `error: ${r.mensaje}` },
      });
      if (!r.ok) return json(ok(m.id, { content: [texto(r.mensaje)], isError: true }));
      if ("porConfirmar" in r) {
        return json(
          ok(m.id, {
            content: [texto(`NO se hizo todavía: «${r.porConfirmar.resumen}» quedó POR CONFIRMAR (solicitud ${r.porConfirmar.id}). Una persona de Gerencia debe aprobarlo en el panel (Ajustes › Por confirmar) o por Telegram.`)],
            isError: true,
          }),
        );
      }
      const { datos, adjunto } = separarAdjunto(r.datos);
      const salida = JSON.stringify(datos ?? null, null, 2);
      return json(ok(m.id, { content: [texto(salida.length > 60_000 ? `${salida.slice(0, 60_000)}\n…(recortado: pida menos con los filtros o por páginas)` : salida), ...(adjunto ? [contenidoDe(adjunto)] : [])] }));
    }
    default:
      return m.id === undefined ? new Response(null, { status: 202 }) : json(err(m.id, ERR.metodo, `Método desconocido: ${m.method}`));
  }
}

function buscarPorNombreMcp(nombre: string): string | null {
  return CATALOGO.find((a) => nombreMcp(a.id) === nombre)?.id ?? null;
}
