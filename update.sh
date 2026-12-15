#!/usr/bin/env bash
# =============================================================================
# Netpush Update Script
# =============================================================================
# Atualiza uma instalação existente do Netpush na VPS.
#
# Fluxo:
#   1. docker compose pull        (baixa imagens atualizadas)
#   2. docker compose down        (para containers atuais)
#   3. docker compose up -d       (sobe com as novas versões)
#   4. health check               (verifica se a API respondeu)
#
# Uso: ./update.sh [--sem-build]
# =============================================================================
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -f .env ]; then
  echo "ERRO: .env não encontrado. Esta parece ser uma instalação nova."
  echo "Execute python3 instalar.py para instalar do zero."
  exit 1
fi

echo "📥 Baixando imagens atualizadas..."
docker compose pull

echo "🛑 Parando containers atuais..."
docker compose down

if [ "${1:-}" = "--sem-build" ]; then
  echo "🚀 Subindo containers (sem rebuild)..."
  docker compose up -d --wait --wait-timeout 120
else
  echo "🚀 Subindo containers (com rebuild)..."
  docker compose up -d --build --wait --wait-timeout 120
fi

echo "🔍 Verificando saúde da API..."
docker compose exec -T netpush node -e '
const {setTimeout: sleep} = require("node:timers/promises");
(async () => {
  for (let attempt = 0; attempt < 15; attempt++) {
    try {
      const res = await fetch("http://127.0.0.1:3333/api/health", {
        signal: AbortSignal.timeout(3000)
      });
      if (res.ok) {
        const data = await res.json();
        console.log("API Netpush ativa.");
        if (data.socket?.connected) {
          console.log("Socket.IO conectado ao Ticketz.");
        } else {
          console.log("Aviso: Socket.IO ainda conectando ao Ticketz.");
        }
        return;
      }
    } catch {}
    await sleep(2000);
  }
  console.error("A API do Netpush não respondeu após 30s.");
  process.exitCode = 1;
})();
'

echo "✅ Atualização concluída com sucesso!"
