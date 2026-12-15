import axios from "axios";
import crypto from "crypto";
import { PoolClient } from "pg";
import { getPool } from "./db";
import { configuredNtfyServer, internalNtfy, sealPublisherToken } from "./ntfy";

export const publicNtfy = configuredNtfyServer(process.env.URL_NTFY ?? "");
const key = process.env.PROVISION_KEY;
const prefix = (process.env.ENV_TOPICO_PREFIXO || "netsapp").toLowerCase();

function slug(name: string, fallback: string, limit: number) {
  return name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").slice(0, limit).replace(/^-+|-+$/g, "") || fallback;
}

function generateTopic(company: string, name: string) {
  if (!/^[a-z0-9_]{1,16}$/.test(prefix)) throw new Error("Prefixo inválido");
  const letters = "abcdefghijklmnopqrstuvwxyz0123456789";
  const suffix = Array.from({ length: 12 }, () => letters[crypto.randomInt(letters.length)]).join("");
  const companyName = slug(company, "empresa", Math.floor((49 - prefix.length) / 2));
  const userName = slug(name, "usuario", 49 - prefix.length - companyName.length);
  return [prefix, companyName, userName, suffix].join("-");
}

async function provision(payload: object) {
  if (!key || !publicNtfy) throw new Error("Configuração local ausente");
  const { data } = await axios.post("http://provisioner:8080/", payload, {
    headers: { Authorization: "Bearer " + key },
    proxy: false, maxRedirects: 0, maxContentLength: 4096, timeout: 30000
  });
  return data;
}

async function ensurePublisherLocked(client: PoolClient, id: number) {
  const company = (await client.query("SELECT local_publisher FROM companies WHERE id=$1 FOR UPDATE", [id])).rows[0];
  if (!company) throw new Error("Empresa não encontrada");
  if (company.local_publisher) return;
  const { token } = await provision({ action: "publisher", company: id });
  if (!/^tk_[a-zA-Z0-9_-]{29}$/.test(token)) throw new Error("Token inválido");
  await client.query("UPDATE companies SET local_publisher=$1 WHERE id=$2",
    [sealPublisherToken(id, internalNtfy, token), id]);
}

export async function ensurePublisher(id: number) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await ensurePublisherLocked(client, id);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function removeLocalReader(company: number, user: { id: number; local_topic: string | null; pending_topic: string | null }) {
  const topic = [user.local_topic, user.pending_topic].filter(Boolean);
  if (topic.length) await provision({ action: "delete-reader", company, user: user.id, topic });
}

export async function removeLocalPublisher(company: number) {
  await provision({ action: "delete-publisher", company });
}

export function localSettings(company: number, user: any) {
  return {
    topic: user.local_topic,
    pending: !!user.pending_topic,
    reader: user.local_topic ? `np-c${company}-u${user.id}` : null
  };
}

type Operation = "create" | "rotate" | "password";

export async function manageReader(company: number, user: number, action: Operation, previous?: string) {
  const pool = getPool();
  const ids = [company, user];
  const current = (await pool.query(`
    SELECT u.*, c.name AS company_name FROM users u JOIN companies c ON u.company_id=c.id
    WHERE u.company_id=$1 AND u.id=$2`, ids)).rows[0];
  if (!current) return null;
  if (action === "rotate" && (!previous || previous !== current.local_topic)) return null;
  if (action !== "password" && (!current.local_topic || action === "rotate")) {
    // Guarda o destino antes da CLI. Uma falha parcial retoma o mesmo tópico.
    await pool.query(`UPDATE users SET pending_topic=$3 WHERE company_id=$1 AND id=$2
      AND pending_topic IS NULL AND local_topic IS NOT DISTINCT FROM $4`,
      [...ids, generateTopic(current.company_name, current.name || ""), current.local_topic]);
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const locked = await client.query("SELECT id FROM companies WHERE id=$1 FOR UPDATE", [company]);
    if (!locked.rowCount) {
      await client.query("ROLLBACK");
      return null;
    }
    const row = (await client.query("SELECT * FROM users WHERE company_id=$1 AND id=$2 FOR UPDATE", ids)).rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      return null;
    }
    await ensurePublisherLocked(client, company);
    let password: string | undefined;
    if (action === "password") {
      if (!row.local_topic || row.pending_topic) throw new Error("Conta pendente");
      ({ password } = await provision({ action, company, user }));
    } else if (row.pending_topic) {
      ({ password } = await provision({
        action: "reader", company, user, topic: row.pending_topic, previous: row.local_topic
      }));
      await client.query("UPDATE users SET local_topic=pending_topic, pending_topic=NULL WHERE company_id=$1 AND id=$2", ids);
      row.local_topic = row.pending_topic;
      row.pending_topic = null;
    }
    await client.query("COMMIT");
    return { ...localSettings(company, row), password };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function switchServer(company: number, managed: boolean) {
  if (managed) await ensurePublisher(company);
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const { rows: [row] } = await client.query("SELECT * FROM companies WHERE id=$1 FOR UPDATE", [company]);
    if (managed && !row.managed) {
      const waiting = await client.query(`SELECT id FROM users WHERE company_id=$1
        AND (local_topic IS NULL OR pending_topic IS NOT NULL) LIMIT 1`, [company]);
      if (waiting.rowCount) {
        await client.query("ROLLBACK");
        return false;
      }
    }
    await client.query("UPDATE companies SET managed=$2 WHERE id=$1", [company, managed]);
    await client.query("COMMIT");
    return true;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
