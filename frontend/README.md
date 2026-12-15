# 📱 Netpush Frontend

Painel web para configuração de notificações da empresa.

## Estrutura
- `src/` - Código fonte React/Vite
- `public/` - Assets estáticos
- `index.html` - Ponto de entrada

## Como rodar em desenvolvimento
```bash
cd frontend
npm install
npm run dev
```

## Build para produção
```bash
cd frontend
npm run build
```

## Variáveis de ambiente
Copie `.env.example` e configure:

```
VITE_API_BASE=https://push.ticke.tz/api
VITE_WS_BASE=https://push.ticke.tz
VITE_COMPANY_TOKEN=seu_token_ntfy
```
