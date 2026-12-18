import { matchesWebhook, publishWebhook, webhookPayload } from "./webhook";
import { parseId, validJrt, safeError, logField, ticketzOrigin } from "./guards";
import { randomBytes } from "node:crypto";
import { io as ioClient, Socket } from "socket.io-client";
import axios from "axios";
import { userNtfyTopic, publishNtfy, openPublisherToken, sealPublisherToken } from "./ntfy";
import { getPool, getUsersByCompany, getSession, setSession } from "./db";

/**
 * Netpush — cliente Socket.IO do Ticketz PRO (contrato validado em 2026-12-12).
 *
 * O contrato abaixo foi verificado com o Ticketz PRO e comparado com o
 * código de referência do Ticketz OSS.
 *
 * Contrato validado:
 *  1. Auth: o backend lê `token` do handshake (`socket.handshake.query`) e valida
 *     como JWT (payload { id, companyId, profile, super }, **expira em 15m**).
 *     Token inválido → socket.disconnect() imediato e silencioso.
 *  2. Handshake: o backend registra os handlers de forma assíncrona e só no fim
 *     emite `"ready"`. O frontend oficial espera "ready" antes de emitir
 *     `joinNotification` — emitir direto no "connect" pode PERDER o evento por
 *     race condition (bug do código anterior deste arquivo).
 *  3. `joinNotification`:
 *       admin → socket.join(`company-${companyId}-notification`)
 *       user  → socket.join(`queue-${queueId}-notification`) por fila do usuário.
 *     (join duplicado é inofensivo: o backend deduplica por contador por socket)
 *  4. Eventos recebidos nas rooms de notificação:
 *       `company-${companyId}-appMessage` → { action: "create"|"update", message, ticket, contact }
 *       `company-${companyId}-ticket`     → { action: "update"|"updateUnread"|"delete", ticket?, ticketId? }
 *  5. Login: POST /auth/login { email, password } → { token, user } + Set-Cookie jrt (7 dias).
 *     ⚠ EFEITO COLATERAL: cada login emite `company-${companyId}-auth` para a room
 *       `user-${id}` — o frontend web do MESMO usuário se desloga ("Sua conta foi
 *       acessada em outro computador"). Por isso o netpush:
 *       - persiste o cookie jrt no banco (tabela meta) e sobrevive a restarts;
 *       - renova o access token via POST /auth/refresh_token (cookie jrt), que
 *         NÃO emite esse evento;
 *       - só faz login quando não tem cookie válido.
 *     Usar o administrador de integração dedicado netpush.
 */

const TICKETZ_URL = ticketzOrigin(process.env.TICKETZ_URL || "http://backend:3000");
const ticketz = axios.create({
  baseURL: TICKETZ_URL, allowAbsoluteUrls: false, maxRedirects: 0, proxy: false,
  maxContentLength: 8 * 1024 * 1024, timeout: 15000
});
const TICKETZ_EMAIL = process.env.TICKETZ_EMAIL || "";
const TICKETZ_PASSWORD = process.env.TICKETZ_PASSWORD || "";
const FRONTEND_URL = ticketzOrigin(process.env.TICKETZ_FRONTEND_URL || "", true);
const IGNORE_GROUPS = (process.env.IGNORE_GROUPS || "true").toLowerCase() === "true";

function log(...args: any[]) {
  console.log(`[netpush:socket ${new Date().toISOString()}]`, ...args);
}

type ConnectionAccount = { email: string; password: string };
function createConnection(account: ConnectionAccount, expectedCompany?: number, version?: string) {
  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const sessionKey = expectedCompany ? "ticketz_jrt:" + expectedCompany + ":" + version : "ticketz_jrt";
  let socket: Socket | null = null;
  let accessToken = "";
  let jrtCookie = "";
  let companyId: number | null = null;
  let userId: number | null = null;
  let lastTokenRefresh = 0;
  let lastSocketReadyAt: string | null = null;
  let tokenRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  let tokenRequest: Promise<void> | undefined;
  const seenMessageIds = new Set<string>();
  const SEEN_LIMIT = 500;
  const openingChecks = new Set<string>();
  const OPENING_WINDOW_MS = 8000;

  function captureJrt(res: any) {
    const setCookie = res.headers?.["set-cookie"];
    const raw = Array.isArray(setCookie)
      ? setCookie.find((c: string) => c.startsWith("jrt="))
      : setCookie;
    const cookie = typeof raw === "string" ? raw.split(";")[0] : null;
    if (!stopped && validJrt(cookie)) {
      jrtCookie = cookie;
      void setSession(sessionKey, cookie).catch(() => log("Falha ao guardar sessão do Ticketz"));
    }
  }

  function acceptSession(data: any) {
    const id = parseId(data?.user?.companyId);
    if (!id || (expectedCompany && id !== expectedCompany) || (companyId && id !== companyId) ||
        data?.user?.profile !== "admin" || typeof data?.token !== "string" ||
        !/^[a-zA-Z0-9_.-]{1,8192}$/.test(data.token)) {
      throw new Error("A credencial deve ser de um administrador da empresa selecionada no Ticketz.");
    }
    accessToken = data.token;
    companyId = id || companyId;
    userId = parseId(data?.user?.id) ?? userId;
  }

  /** Login no Ticketz (derruba sessões web do mesmo usuário — usar com parcimônia). */
  async function login(): Promise<void> {
    if (!account.email || !account.password) {
      throw new Error("TICKETZ_EMAIL/TICKETZ_PASSWORD não configurados no .env do netpush");
    }
    const res = await ticketz.post(
      `/auth/login`,
      account,
      { headers: { "Content-Type": "application/json" }, timeout: 15000 }
    );
    acceptSession(res.data);
    captureJrt(res);
    lastTokenRefresh = Date.now();
    log(`login OK: user ${userId} (companyId ${companyId}, profile ${res.data?.user?.profile})`);
  }

  /** Renova o access token com o cookie jrt — SEM derrubar sessões web. */
  async function refreshToken(): Promise<void> {
    if (!jrtCookie) throw new Error("sem cookie jrt para refresh");
    const res = await ticketz.post(
      `/auth/refresh_token`,
      {},
      { headers: { Cookie: jrtCookie }, timeout: 15000 }
    );
    acceptSession(res.data);
    captureJrt(res);
    lastTokenRefresh = Date.now();
    log("access token renovado via /auth/refresh_token (sem kick de sessão web)");
  }

  /**
   * Garante access token válido.
   * Ordem: token em memória recente → refresh via cookie jrt (persistido no DB,
   * sobrevive a restarts) → login com email/senha (último recurso).
   */
  async function ensureToken(force = false): Promise<void> {
    const fresh = Date.now() - lastTokenRefresh < 5 * 60 * 1000;
    if (!force && accessToken && fresh) return;
    tokenRequest ??= renewToken().finally(() => { tokenRequest = undefined; });
    return tokenRequest;
  }

  async function renewToken(): Promise<void> {
    if (!jrtCookie) {
      const stored = await getSession(sessionKey).catch(() => null);
      if (stored) {
        jrtCookie = stored;
        log("cookie jrt recuperado do banco (evita novo login no Ticketz)");
      }
    }

    if (jrtCookie) {
      try {
        await refreshToken();
        return;
      } catch (err: any) {
        const status = err?.response?.status;
        log(`refresh_token falhou (${safeError(err)}); caindo para login`);
        if (status === 401 || status === 403) jrtCookie = "";
      }
    }

    await login();
  }

  function start(delayMs = 0) {
    if (stopped) return;
    if (delayMs) {
      retryTimer = setTimeout(start, delayMs);
      return;
    }
    connect().catch(err => {
      console.error("[netpush:socket] falha inicial ao conectar:", safeError(err));
      // login pode falhar por rede/credenciais; tenta novamente com backoff.
      if (!stopped) retryTimer = setTimeout(start, 60000 + Math.floor(Math.random() * 30000));
    });
  }

  async function connect(alreadyAuthenticated = false) {
    if (!alreadyAuthenticated) await ensureToken(true);
    if (stopped) return;

    if (socket) {
      socket.removeAllListeners();
      socket.disconnect();
      socket = null;
    }

    socket = ioClient(TICKETZ_URL, {
      // Mesma configuração do frontend oficial do Ticketz (SocketContext.js):
      // transports websocket + token JWT no query. pingTimeout/pingInterval
      // ficam nos defaults do socket.io-client (20s/25s), equivalentes.
      transports: ["websocket"],
      query: { token: accessToken },
      // Ticketz PRO também exige o cookie de refresh jrt no handshake Socket.IO.
      // O JWT sozinho autentica a API, mas o servidor encerra o socket sem este cookie.
      ...(jrtCookie ? { extraHeaders: { Cookie: jrtCookie } } : {}),
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 30000
    });

    registerConnectionListeners();
  }

  function registerConnectionListeners() {
    if (!socket) return;

    socket.on("connect", () => {
      log(`Socket.IO conectado ao Ticketz`);
    });

    // Momento seguro do handshake: emitido pelo backend DEPOIS de registrar
    // todos os handlers (validado no bundle PRO e no código aberto).
    socket.on("ready", () => {
      lastSocketReadyAt = new Date().toISOString();
      registerCompanyEvents();
      socket?.emit("joinNotification");
      log(`joinNotification emitido após registrar listeners; company ${companyId}`);
      scheduleTokenRefresh();
    });

    socket.on("disconnect", reason => {
      lastSocketReadyAt = null;
      log("desconectado do Ticketz:", reason);
      if (reason === "io server disconnect" && !stopped) {
        retryTimer = setTimeout(start, 15000 + Math.floor(Math.random() * 15000));
      }
    });

    socket.on("connect_error", async (err: any) => {
      log("connect_error:", safeError(err));
      // Mais provável: JWT expirado (15 min) durante uma reconexão. Renova e
      // atualiza o query usado pela reconexão automática do socket.io-client.
      try {
        await ensureToken(true);
        if (socket) {
          (socket.io.opts as any).query = {
            ...((socket.io.opts as any).query || {}),
            token: accessToken
          };
          (socket.io.opts as any).extraHeaders = jrtCookie ? { Cookie: jrtCookie } : {};
          log("token atualizado para a próxima tentativa de reconexão");
        }
      } catch (e: any) {
        log("falha ao renovar token na reconexão:", safeError(e));
      }
    });
  }

  /** Renova JWT/cookie antes do limite de 15 min para reconexões futuras. */
  function scheduleTokenRefresh() {
    if (tokenRefreshTimer) clearTimeout(tokenRefreshTimer);
    if (stopped) return;
    tokenRefreshTimer = setTimeout(async () => {
      try {
        await ensureToken(true);
        if (socket) {
          (socket.io.opts as any).query = { token: accessToken };
          (socket.io.opts as any).extraHeaders = jrtCookie ? { Cookie: jrtCookie } : {};
          log("credenciais Socket.IO renovadas para a próxima conexão");
        }
      } catch (err: any) {
        log("falha ao renovar credenciais Socket.IO:", safeError(err));
      } finally {
        scheduleTokenRefresh();
      }
    }, 10 * 60 * 1000 + Math.floor(Math.random() * 60000));
  }

  /** Registra os listeners dos eventos da empresa (idempotente). */
  function registerCompanyEvents() {
    if (!socket || companyId == null) return;
    const ticketEvent = `company-${companyId}-ticket`;
    const messageEvent = `company-${companyId}-appMessage`;

    socket.off(messageEvent, onAppMessage);
    socket.on(messageEvent, onAppMessage);

    socket.off(ticketEvent, onTicketEvent);
    socket.on(ticketEvent, onTicketEvent);

    log(`escutando eventos: ${messageEvent} | ${ticketEvent}`);
  }

  /**
   * Evento de nova mensagem — fonte primária de notificação do netpush.
   * Payload: { action: "create"|"update", message, ticket, contact }
   * Rooms destinatárias incluem `company-${companyId}-notification` (admin).
   */
  async function onAppMessage(data: any) {
    try {
      if (!data || stopped || (expectedCompany && legacy.status().companyId === expectedCompany)) return;
      if (data.action !== "create") return; // update/delete não geram notificação
      const message = data.message || null;
      if (!message || (message.ticketId != null && !parseId(message.ticketId))) return;
      if (companyId == null || [data.ticket, message, message.ticket].some(
        item => item?.companyId != null && Number(item.companyId) !== Number(companyId)
      )) return;
      if (message.fromMe) return; // mensagens enviadas por atendentes não notificam

      let ticket = data.ticket || message.ticket || null;
      let uuid = ticketUuid(data.ticket) ?? ticketUuid(message.ticket);
      let uuidSource = uuid ? "socket" : "ausente";
      const contact = data.contact || ticket?.contact || null;

      if (!ticket && message.ticketId) {
        ticket = await fetchTicket(message.ticketId);
        uuid = ticketUuid(ticket);
        if (uuid) uuidSource = "api";
      }
      if (!ticket) {
        log(`appMessage sem ticket resolvível (message ${logField(message.id)}) — ignorado`);
        return;
      }
      if (!parseId(ticket.id) || (message.ticketId != null && parseId(ticket.id) !== parseId(message.ticketId))) return;
      if (ticket.companyId != null && Number(ticket.companyId) !== Number(companyId)) return;
      if (IGNORE_GROUPS && ticket.isGroup) return;

      if (!uuid && ticket.id != null && (data.ticket || message.ticket)) {
        uuid = ticketUuid(await fetchTicket(ticket.id));
        if (uuid) uuidSource = "api";
      }

      await processMessage(ticket, message, contact, uuid, uuidSource, "appMessage");
    } catch (err: any) {
      console.error("[netpush:socket] erro tratando appMessage:", safeError(err));
    }
  }

  async function processMessage(ticket: any, message: any, contact: any, uuid: string | undefined, uuidSource: string, source: string) {
    if (stopped || !parseId(ticket.id) || (ticket.queueId != null && !parseId(ticket.queueId)) ||
        (ticket.userId != null && !parseId(ticket.userId))) return;
    const key = String(message.id ?? `${message.ticketId}:${message.createdAt}`);
    if (seenMessageIds.has(key)) return;
    seenMessageIds.add(key);
    if (seenMessageIds.size > SEEN_LIMIT) {
      const oldest = seenMessageIds.values().next().value;
      if (oldest !== undefined) seenMessageIds.delete(oldest);
    }
    log(`${source}: id=${logField(message.id)} ticket #${ticket.id} status=${logField(ticket.status)} fila=${ticket.queueId ?? "-"} resp=${ticket.userId ?? "-"} uuidFonte=${uuidSource}`);
    try {
      await notifyUsersForMessage(ticket, message, contact, uuid);
    } catch (err) {
      seenMessageIds.delete(key);
      throw err;
    }
  }

  /** O PRO pode emitir só a atualização de ticket quando a primeira mensagem cria o atendimento. */
  async function checkOpeningMessage(ticket: any) {
    const opening = Date.parse(ticket.createdAt);
    if (!Number.isSafeInteger(ticket.id) || ticket.id <= 0 ||
        !Number.isFinite(opening) || Math.abs(Date.now() - opening) > OPENING_WINDOW_MS) return;
    const expectedCompany = companyId;
    const key = `${expectedCompany}:${ticket.id}`;
    if (openingChecks.has(key)) return;
    openingChecks.add(key);
    setTimeout(() => openingChecks.delete(key), OPENING_WINDOW_MS * 2).unref();

    for (const delay of [750, 1500]) {
      await new Promise(resolve => setTimeout(resolve, delay));
      if (stopped || companyId !== expectedCompany) return;
      const { data } = await ticketz.get(`/messages/${ticket.id}`, {
        headers: { Authorization: `Bearer ${accessToken}`, Cookie: jrtCookie },
        params: { markAsRead: "false" },
        timeout: 5000
      });
      const current = data?.ticket;
      if (Number(current?.id) !== ticket.id || Number(current?.companyId) !== Number(expectedCompany) ||
          current?.status !== "pending" || (IGNORE_GROUPS && current.isGroup) ||
          data.hasMore !== false || !Array.isArray(data.messages)) return;
      const first = [...data.messages].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0];
      if (!first) continue;
      const messageAt = Date.parse(first.createdAt);
      if (!first.id || first.fromMe !== false || Number(first.ticketId) !== ticket.id ||
          (first.companyId != null && Number(first.companyId) !== Number(expectedCompany)) ||
          !Number.isFinite(messageAt) || Math.abs(messageAt - opening) > OPENING_WINDOW_MS) return;
      const uuid = ticketUuid(current) ?? ticketUuid(ticket);
      await processMessage({ ...ticket, ...current }, first, current.contact ?? ticket.contact, uuid,
        uuid ? "ticket" : "ausente", "mensagem inicial via API");
      return;
    }
  }

  function ticketUuid(ticket: any): string | undefined {
    const uuid = ticket?.uuid;
    return typeof uuid === "string" &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(uuid) ? uuid : undefined;
  }

  /** Fallback REST quando o evento chega sem o ticket ou sem seu UUID. */
  async function fetchTicket(rawId: unknown): Promise<any | null> {
    const ticketId = parseId(rawId);
    if (!ticketId) return null;
    try {
      const res = await ticketz.get(`/tickets/${ticketId}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        timeout: 10000
      });
      if (parseId(res.data?.id) !== ticketId ||
          (res.data.companyId != null && parseId(res.data.companyId) !== companyId)) return null;
      return res.data;
    } catch (err: any) {
      log(`GET /tickets/${ticketId} falhou: ${safeError(err)}`);
      return null;
    }
  }

  /**
   * Roteamento por status do ticket.
   * Aplica as filas registradas no Netpush aos dois status.
   * Tickets abertos exigem também que o usuário seja admin ou responsável.
   */
  async function notifyUsersForMessage(ticket: any, message: any, contact: any, uuid?: string) {
    const pool = getPool();
    const compRes = await pool.query("SELECT * FROM companies WHERE ticketz_company_id = $1", [
      companyId
    ]);
    const company = compRes.rows[0];
    if (!company) {
      log(`empresa ticketz ${companyId} não cadastrada no netpush — evento ignorado`);
      return;
    }

    const bodyPreview = previewMessage(message);
    const name = contact?.name || ticket?.contact?.name;
    const contactName = typeof name === "string" ? name.slice(0, 100).replace(/[\x00-\x1f\x7f]/g, " ") : "Contato";

    await pool.query(
      "INSERT INTO notifications (company_id, ticket_id, message, type) VALUES ($1, $2, $3, $4)",
      [company.id, ticket.id, bodyPreview, "message"]
    );

    const clickUrl = uuid ? `${FRONTEND_URL}/tickets/${uuid}` : undefined;

    const webhook = company.webhook_config;
    const queueId = parseId(ticket.queueId);
    if (companyId !== null && webhook && matchesWebhook(webhook, ticket.status, queueId)) {
      void publishWebhook(company.id, webhook, webhookPayload({
        companyId, ticket, message, contact, ticketUuid: uuid, ticketUrl: clickUrl,
        preview: bodyPreview, frontendOrigin: FRONTEND_URL
      }));
    }

    if (company.managed ? !company.local_publisher : !company.ntfy_server_url) return;
    const users = await getUsersByCompany(company.id);
    const publisher = {
      companyId: company.id,
      serverUrl: company.ntfy_server_url,
      managed: company.managed,
      sealedToken: company.managed ? company.local_publisher : company.ntfy_publisher_ciphertext
    };
    for (const u of users) {
      const topic = company.managed ? u.local_topic : userNtfyTopic(company.ntfy_topic, u);
      if (!topic) continue;
      const destination = { ...publisher, topic, priority: u.ntfy_priority };
      const queues: number[] = u.queues ?? [];
      if (ticket.queueId == null) {
        if (!u.is_admin || !u.notify_without_queue) continue;
      } else if (queues.length && !queues.includes(Number(ticket.queueId))) continue;

      if (ticket.status === "pending") {
        if (!u.notify_pending) continue;
        await publishNtfy(
          destination,
          `💬 Nova mensagem pendente · ${contactName}`,
          `Ticket #${ticket.id}${ticket.queueId ? ` · fila ${ticket.queueId}` : ""}: ${bodyPreview}`,
          clickUrl
        );
      } else if (ticket.status === "open") {
        if (!u.notify_open) continue;
        const isResponsible = ticket.userId != null && u.ticketz_user_id === Number(ticket.userId);
        if (u.is_admin || isResponsible) {
          await publishNtfy(
            destination,
            isResponsible && !u.is_admin
              ? `💬 Nova mensagem · seu ticket #${ticket.id}`
              : `💬 Nova mensagem · ${contactName} (#${ticket.id})`,
            bodyPreview,
            clickUrl
          );
        }
      }
    }
  }

  /**
   * Evento de ticket — registrado para auditoria (tabela notifications).
   * A abertura de um pending novo também confirma a mensagem inicial via API.
   */
  async function onTicketEvent(data: any) {
    try {
      if (!data || stopped || (expectedCompany && legacy.status().companyId === expectedCompany)) return;
      const ticket = data.ticket || null;
      const ticketId = parseId(ticket?.id ?? data.ticketId);
      if (!ticketId) return;
      log(`ticket event: action=${logField(data.action)} ticketId=${ticketId} status=${logField(ticket?.status)}`);
      if (!ticket || companyId == null || (ticket.companyId != null && Number(ticket.companyId) !== Number(companyId))) return;
      if ((data.action === "update" || data.action === "create") && ticket.status === "pending") {
        void checkOpeningMessage(ticket).catch(err =>
          log(`consulta da mensagem inicial do ticket #${ticket.id} falhou (${safeError(err)})`)
        );
      }

      const pool = getPool();
      const compRes = await pool.query("SELECT id FROM companies WHERE ticketz_company_id = $1", [
        companyId
      ]);
      const company = compRes.rows[0];
      if (!company) return;

      await pool.query(
        "INSERT INTO notifications (company_id, ticket_id, message, type) VALUES ($1, $2, $3, $4)",
        [company.id, ticketId, `action=${logField(data.action)} status=${logField(ticket.status)}`, "ticket"]
      );
    } catch (err: any) {
      console.error("[netpush:socket] erro tratando ticket event:", safeError(err));
    }
  }

  function previewMessage(message: any, short = false) {
    const body = typeof message?.body === "string" ? message.body.replace(/\x00/g, "") : "";
    if (body.startsWith('{"ticketzvCard"')) return "🪪 Cartão de contato";
    switch (message?.mediaType) {
      case "image":
        return "📷 Imagem";
      case "audio":
        return "🎤 Áudio";
      case "video":
        return "🎥 Vídeo";
      case "document":
        return "📎 Documento";
      default:
        return short ? body.slice(0, 40) : body.slice(0, 120) || "Nova mensagem";
    }
  }

  function status() {
    return {
      connected: !!socket?.connected,
      companyId,
      userId,
      tokenAgeSec: lastTokenRefresh ? Math.round((Date.now() - lastTokenRefresh) / 1000) : null,
      hasRefreshCookie: !!jrtCookie,
      lastSocketReadyAt
    };
  }

  return { start, status, login, connect, stop() {
    stopped = true;
    clearTimeout(retryTimer);
    if (tokenRefreshTimer) clearTimeout(tokenRefreshTimer);
    socket?.removeAllListeners();
    socket?.disconnect();
  } };
}

const legacy = createConnection({ email: TICKETZ_EMAIL, password: TICKETZ_PASSWORD });
const connections = new Map<number, ReturnType<typeof createConnection>>();
const configuring = new Set<number>();

export function disconnectCompanyTicketz(id: number) {
  connections.get(id)?.stop();
  connections.delete(id);
}

export function getSocketStatus() {
  const all = [legacy, ...connections.values()].map(connection => connection.status());
  return all.find(status => status.connected) ?? all[0];
}

export function ticketzCompanyStatus(id: number) {
  const session = connections.get(id)?.status();
  const current = legacy.status();
  const status = current.companyId === id ? current : session;
  return { fromEnv: current.companyId === id, connected: !!status?.connected && !!status.lastSocketReadyAt };
}

export function initSocket() {
  legacy.start();
  void getPool().query("SELECT id, ticketz_company_id, ticketz_credentials FROM companies WHERE ticketz_credentials IS NOT NULL")
    .then(({ rows }) => {
      for (const [index, row] of rows.entries()) {
        try {
          const saved = JSON.parse(openPublisherToken(row.id, "ticketz-credentials", row.ticketz_credentials));
          const connection = createConnection(saved.account, row.ticketz_company_id, saved.version);
          connections.set(row.ticketz_company_id, connection);
          connection.start(index * 250);
        } catch {
          log("Não foi possível ler a configuração do Ticketz da empresa", row.ticketz_company_id);
        }
      }
    }).catch(() => log("Falha ao carregar conexões adicionais do Ticketz"));
}

export async function configureTicketz(netpushCompany: number, id: number, account: ConnectionAccount) {
  if (legacy.status().companyId === id || configuring.has(id)) return false;
  configuring.add(id);
  const version = randomBytes(12).toString("hex");
  const connection = createConnection(account, id, version);
  try {
    await connection.login();
    const updated = await getPool().query("UPDATE companies SET ticketz_credentials=$1 WHERE id=$2 AND ticketz_company_id=$3",
      [sealPublisherToken(netpushCompany, "ticketz-credentials", JSON.stringify({ account, version })), netpushCompany, id]);
    if (!updated.rowCount) {
      connection.stop();
      return false;
    }
    disconnectCompanyTicketz(id);
    connections.set(id, connection);
    // A autenticação já foi validada. O handshake e as tentativas seguintes são assíncronos.
    await connection.connect(true).catch(() => connection.start());
    return true;
  } catch (err) {
    connection.stop();
    throw err;
  } finally {
    configuring.delete(id);
  }
}
