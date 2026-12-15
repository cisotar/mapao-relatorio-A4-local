#!/usr/bin/env bash
# Deploy manual (opcional): o normal é o Netlify publicar sozinho a cada push na main.
set -euo pipefail
cd "$(dirname "$0")"
./build.sh
npx -y netlify-cli deploy --prod --dir dist "$@"
