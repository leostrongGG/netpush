import axios from "axios";
import { configuredNtfyServer, publicHttpsAgent, openPublisherToken, sealPublisherToken } from "./ntfy";
import { parseId, validId } from "./guards";

export type WebhookSettings = {
  url: string;
  enabled: boolean;
  notifyOpen: boolean;
  notifyPending: boolean;
  queues: number[];
  notifyWithoutQueue: boolean;
};

export type StoredWebhook = Omit<WebhookSettings, "url"> & { sealedUrl: string };

export function webhookSettings(input: any): WebhookSettings | null {
  if (typeof input?.url !== "string" || input.url.length > 2048 ||
      typeof input.enabled !== "boolean" || typeof input.notifyOpen !== "boolean" ||
      typeof input.notifyPending !== "boolean" || typeof input.notifyWithoutQueue !== "boolean" ||
      !Array.isArray(input.queues) || input.queues.length > 500 || !input.queues.every(validId) ||
      (input.enabled && !input.notifyOpen && !input.notifyPending)) return null;

  try {
    const url = new URL(input.url.trim());
    if (!configuredNtfyServer(url.origin) || url.username || url.password || url.href.includes("#")) return null;
    return {
      url: url.href, enabled: input.enabled, notifyOpen: input.notifyOpen, notifyPending: input.notifyPending,
      queues: [...new Set<number>(input.queues)], notifyWithoutQueue: input.notifyWithoutQueue
    };
  } catch {
    return null;
  }
}

export function sealWebhook(companyId: number, { url, ...filters }: WebhookSettings): StoredWebhook {
  return { ...filters, sealedUrl: sealPublisherToken(companyId, "company-webhook", url) };
}

export function openWebhook(companyId: number, { sealedUrl, ...filters }: StoredWebhook) {
  return { ...filters, url: openPublisherToken(companyId, "company-webhook", sealedUrl) };
}

export function matchesWebhook(settings: StoredWebhook, status: string, queueId: number | null) {
  const statusAllowed = (status === "open" && settings.notifyOpen) || (status === "pending" && settings.notifyPending);
  return settings.enabled && statusAllowed &&
    (queueId === null ? settings.notifyWithoutQueue : !settings.queues.length || settings.queues.includes(queueId));
}

export function webhookMessage(
  message: { body?: unknown; mediaType?: unknown; mediaUrl?: unknown },
  frontendOrigin: string
) {
  const rawType = message.mediaType;
  const type = typeof rawType === "string" && /^[a-z][a-z0-9_-]{0,63}$/i.test(rawType)
    ? rawType : "text";
  const body = typeof message.body === "string" ? message.body : "";
  const trimmed = body.trim();
  let mediaUrl: string | null = null;
  if (typeof message.mediaUrl === "string") {
    const raw = message.mediaUrl.trim();
    if (raw && raw.length <= 4096 && !/[\x00-\x20\x7f\\]/.test(raw)) {
      try {
        const url = new URL(raw, frontendOrigin + "/backend/");
        if (url.protocol === "https:" && !url.username && !url.password) mediaUrl = url.href;
      } catch {
        // Link ausente ou inválido.
      }
    }
  }
  const compact = type !== "text" || mediaUrl ? trimmed.replace(/\s/g, "") : "";
  const inlineMedia = /^data:/i.test(trimmed) || (compact.length >= 128 && /^[a-z0-9+/_-]+={0,2}$/i.test(compact));
  const structuredContact = /^\{\s*"ticketzvCard"\s*:/.test(trimmed);
  return {
    type,
    content: inlineMedia || structuredContact || (mediaUrl && (trimmed === mediaUrl || trimmed === message.mediaUrl))
      ? "" : body,
    mediaUrl
  };
}

function textField(value: unknown, maxLength = 254) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, maxLength) : null;
}

function eventDate(value: unknown) {
  const time = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

export function webhookPayload(input: {
  companyId: number;
  ticket: any;
  message: any;
  contact: any;
  ticketUuid: string | undefined;
  ticketUrl: string | undefined;
  preview: string;
  frontendOrigin: string;
}) {
  const { companyId, ticket, message, ticketUuid, ticketUrl } = input;
  const ticketId = parseId(ticket.id);
  const queueId = parseId(ticket.queueId);
  const userId = parseId(ticket.userId);
  const whatsappId = parseId(ticket.whatsappId);
  const contactId = parseId(ticket.contactId) ?? parseId(message.contactId);
  const channel = textField(message.channel) ?? textField(ticket.channel);
  const content = webhookMessage(message, input.frontendOrigin);

  function related(record: any, id: number | null) {
    return id !== null && parseId(record?.id) === id &&
      (record.companyId == null || parseId(record.companyId) === companyId);
  }

  const contact = [input.contact, ticket.contact, message.contact].find(record => related(record, contactId));
  const whatsapp = related(ticket.whatsapp, whatsappId) ? ticket.whatsapp : null;
  const queue = related(ticket.queue, queueId) ? ticket.queue : related(message.queue, queueId) ? message.queue : null;
  const user = related(ticket.user, userId) ? ticket.user : related(message.user, userId) ? message.user : null;
  const isGroup = typeof ticket.isGroup === "boolean" ? ticket.isGroup : null;
  const number = textField(contact?.number, 64);
  const email = textField(contact?.email);
  const contactName = textField(contact?.name, 100) ?? "Contato";
  const messageId = textField(message.id, 512) ?? parseId(message.id);

  return {
    event: "ticket.message.created",
    companyId, ticketId, ticketUuid: ticketUuid ?? null, ticketUrl: ticketUrl ?? null,
    status: ticket.status, queueId, userId, contactId, whatsappId, messageId,
    ...content,
    preview: content.content ? input.preview : "",
    contactName,
    metadata: {
      companyId, ticketId, channel,
      whatsapp: whatsappId === null ? null : {
        id: whatsappId, name: textField(whatsapp?.name), channel: textField(whatsapp?.channel) ?? channel
      },
      queue: queueId === null ? null : { id: queueId, name: textField(queue?.name) },
      user: userId === null ? null : { id: userId, name: textField(user?.name) },
      from: contactId === null ? null : { id: contactId, name: textField(contact?.name), number, email, channel, isGroup },
      ticket: {
        id: ticketId, uuid: ticketUuid ?? null, status: ticket.status, companyId, channel,
        queueId, userId, contactId, whatsappId, isGroup,
        createdAt: eventDate(ticket.createdAt), updatedAt: eventDate(ticket.updatedAt)
      },
      message: {
        id: messageId, createdAt: eventDate(message.createdAt),
        fromMe: typeof message.fromMe === "boolean" ? message.fromMe : null,
        quotedMessageId: textField(message.quotedMsgId, 512) ?? parseId(message.quotedMsgId)
      }
    }
  };
}

const delivery = axios.create({
  httpsAgent: publicHttpsAgent, proxy: false, maxRedirects: 0,
  maxContentLength: 32 * 1024, maxBodyLength: 1024 * 1024, timeout: 5000
});
let inFlight = 0;

export async function publishWebhook(companyId: number, settings: StoredWebhook, payload: object) {
  if (inFlight >= 32) {
    console.warn("[netpush:webhook] limite de envios simultâneos atingido", companyId);
    return;
  }
  inFlight++;
  try {
    const destination = webhookSettings(openWebhook(companyId, settings));
    if (!destination) return;
    await delivery.post(destination.url, payload, { signal: AbortSignal.timeout(5000) });
  } catch {
    console.warn("[netpush:webhook] falha na entrega", companyId);
  } finally {
    inFlight--;
  }
}
