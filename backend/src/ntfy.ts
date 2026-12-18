import crypto from "crypto";
import axios from "axios";
import { lookup } from "node:dns";
import { Agent } from "node:https";
import ipaddr from "ipaddr.js";

export function configuredNtfyServer(value: string): string | null {
  try {
    const input = value.trim();
    if (!/^https:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?\/?$/i.test(input)) return null;
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password ||
        url.search || url.hash || url.pathname !== "/" ||
        url.port === "0" || url.hostname.length > 253 || !url.hostname.includes(".") ||
        url.hostname.split(".").some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
        ipaddr.isValid(url.hostname)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

// Valida os endereços no próprio lookup usado para abrir a conexão.
export const publicHttpsAgent = new Agent({
  rejectUnauthorized: true,
  lookup(hostname, options, callback) {
    lookup(hostname, { ...options, all: true }, (error, answers) => {
      if (error) return callback(error, "", 0);
      const publicAnswers = answers.filter(({ address }) => {
        const ip = ipaddr.process(address);
        return ip.range() === "unicast" && (ip.kind() === "ipv4" ||
          (ip as ipaddr.IPv6).match(ipaddr.IPv6.parse("2000::"), 3));
      });
      if (!publicAnswers.length || publicAnswers.length !== answers.length) {
        return callback(new Error("O destino precisa resolver para um endereço público."), "", 0);
      }
      if ("all" in options && options.all) return callback(null, publicAnswers, 0);
      return callback(null, publicAnswers[0].address, publicAnswers[0].family);
    });
  }
});

const key = process.env.NTFY_ENCRYPTION_KEY ?? "";
if (!/^[0-9a-f]{64}$/i.test(key)) throw new Error("NTFY_ENCRYPTION_KEY inválida");
const encryptionKey = Buffer.from(key, "hex");

export function sealPublisherToken(companyId: number, server: string, token: string) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey, iv);
  cipher.setAAD(Buffer.from(`${companyId}|${server}`));
  return Buffer.concat([iv, cipher.update(token, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64");
}

export function openPublisherToken(companyId: number, server: string, sealed: string) {
  const data = Buffer.from(sealed, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey, data.subarray(0, 12));
  decipher.setAAD(Buffer.from(`${companyId}|${server}`));
  decipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString("utf8");
}

const requestOptions = {
  timeout: 8000,
  maxRedirects: 0,
  httpsAgent: publicHttpsAgent,
  proxy: false as const,
  maxContentLength: 64 * 1024
};

export const internalNtfy = "http://ntfy:80";

export function validTopic(topic: unknown): topic is string {
  return typeof topic === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(topic);
}

export async function anonymousRead(server: string, topic: string, managed = false): Promise<"blocked" | "open" | "unknown"> {
  const base = managed ? internalNtfy : configuredNtfyServer(server);
  if (!base || !validTopic(topic)) return "unknown";
  try {
    const response = await axios.get(`${base}/${topic}/auth`, {
      ...requestOptions,
      signal: AbortSignal.timeout(8000),
      validateStatus: () => true
    });
    if ([401, 403].includes(response.status)) return "blocked";
    if (response.status === 200) return "open";
  } catch {
    // Falha de rede impede afirmar que o tópico é restrito.
  }
  return "unknown";
}

export function userNtfyTopic(companyTopic: string, user: {
  id: number;
  ntfy_token: string | null;
  ntfy_topic: string | null;
}) {
  return user.ntfy_topic || `${companyTopic}-u${user.id}-${user.ntfy_token || user.id}`;
}

const priorities = new Map<string, number>([
  ["min", 1], ["low", 2], ["default", 3], ["high", 4], ["max", 5], ["urgent", 5]
]);

export function defaultNtfyPriority(): number {
  const setting = (process.env.NTFY_PRIORITY || "4").trim().toLowerCase();
  return /^[1-5]$/.test(setting) ? Number(setting) : priorities.get(setting) ?? 4;
}

export function validNtfyPriority(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 5;
}

export async function publishNtfy(
  destination: {
    managed?: boolean; companyId: number; serverUrl: string | null; topic: string;
    sealedToken: string | null; priority?: number | null;
  },
  title: string,
  message: string,
  click?: string
): Promise<boolean> {
  if (destination.managed && !destination.sealedToken) return false;
  const base = destination.managed ? internalNtfy : destination.serverUrl && configuredNtfyServer(destination.serverUrl);
  if (!base || !validTopic(destination.topic)) return false;
  const priority = validNtfyPriority(destination.priority) ? destination.priority : defaultNtfyPriority();
  try {
    const headers: Record<string, string> = {};
    if (destination.sealedToken != null) {
      const access = await anonymousRead(base, destination.topic, destination.managed);
      if (access !== "blocked") {
        console.error("[netpush:ntfy] prévia suspensa, leitura anônima:", access);
        return false;
      }
      const token = openPublisherToken(destination.companyId, base, destination.sealedToken);
      if (!/^tk_[A-Za-z0-9_-]{29}$/.test(token)) return false;
      headers.Authorization = `Bearer ${token}`;
    }
    const result = await axios.post(`${base}/`, {
      topic: destination.topic, title, message, priority, tags: ["ticket"], click
    }, {
      ...requestOptions,
      signal: AbortSignal.timeout(10000),
      headers
    });
    if (result.data?.event !== "message" || result.data?.topic !== destination.topic) {
      console.error("[netpush:ntfy] resposta inesperada do servidor");
      return false;
    }
    console.log("[netpush:ntfy] notificação publicada");
    return true;
  } catch (err) {
    const status = axios.isAxiosError(err) ? err.response?.status ?? err.code : undefined;
    console.error("[netpush:ntfy] falha na publicação", status ?? "");
    return false;
  }
}
