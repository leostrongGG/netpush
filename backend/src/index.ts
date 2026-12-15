import "dotenv/config";
import express, { ErrorRequestHandler } from "express";
import { initSocket, getSocketStatus } from "./socket";
import { initDb } from "./db";
import { apiRouter } from "./api";

const PORT = process.env.PORT || 3333;

async function main() {
  await initDb();
  initSocket();

  const app = express();
  app.disable("x-powered-by");
  app.set("query parser", "simple");
  app.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.use(express.json({ limit: "32kb", inflate: false }));

  // Health check com o status da conexão Socket.IO com o Ticketz.
  app.get("/api/health", (_req, res) =>
    res.json({ ok: true, service: "netpush", socket: { connected: getSocketStatus().connected, lastSocketReadyAt: getSocketStatus().lastSocketReadyAt } })
  );
  app.use("/api", apiRouter);

  const handleError: ErrorRequestHandler = (err, _req, res, _next) => {
    const status = [400, 413, 415].includes(err?.status) ? err.status : 500;
    res.status(status).json({ error: "Não foi possível processar a solicitação." });
  };
  app.use(handleError);

  app.listen(PORT, () => {
    console.log(`Netpush backend listening on port ${PORT}`);
  });
}

main().catch(() => {
  console.error("Falha ao iniciar o backend. Verifique configuração e banco de dados.");
  process.exit(1);
});
