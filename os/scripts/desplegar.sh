#!/usr/bin/env bash
# Despliega el Worker con los dominios propios de empresas.json
# (<empresa>crm.juancitoads.com). Si Cloudflare no deja ponerlos —lo normal es
# que al token le falte el permiso sobre la zona juancitoads.com—, despliega
# igual SIN ellos y lo avisa: el sistema nunca se queda sin publicar por el
# dominio, y sigue entrando por workers.dev/e/<empresa>.
#
# Deja la salida de wrangler en /tmp/deploy.log y, en GitHub Actions, escribe
# `dominios=si|no` en $GITHUB_OUTPUT.
set -uo pipefail
cd "$(dirname "$0")/.."

salida() { [ -n "${GITHUB_OUTPUT:-}" ] && echo "$1" >> "$GITHUB_OUTPUT"; return 0; }

if npx wrangler deploy 2>&1 | tee /tmp/deploy.log; then
  if grep -q 'custom_domain = true' wrangler.toml; then salida "dominios=si"; else salida "dominios=no"; fi
  exit 0
fi

if ! grep -q 'custom_domain = true' wrangler.toml; then
  exit 1
fi

cp /tmp/deploy.log /tmp/deploy-con-dominios.log
echo "::warning title=Dominios propios::Cloudflare no dejó poner <empresa>crm.juancitoads.com. Se publica igual sin ellos (sigue entrando por workers.dev/e/<empresa>). Lo más probable: al token CLOUDFLARE_API_TOKEN le faltan, en la zona juancitoads.com, los permisos «DNS: Editar» y «Rutas de Workers: Editar»."
node scripts/config.mjs --sin-dominios
if npx wrangler deploy 2>&1 | tee /tmp/deploy.log; then
  salida "dominios=no"
  git checkout -- wrangler.toml 2>/dev/null || node scripts/config.mjs
  exit 0
fi
git checkout -- wrangler.toml 2>/dev/null || node scripts/config.mjs
exit 1
