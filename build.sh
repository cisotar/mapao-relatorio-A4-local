#!/usr/bin/env bash
# Monta dist/ só com os arquivos do app (usado pelo Netlify e pelo deploy.sh).
set -euo pipefail
cd "$(dirname "$0")"
rm -rf dist && mkdir dist
cp index.html app.js style.css sw.js manifest.webmanifest dist/
cp -r icons img professores causas-providencias dist/
