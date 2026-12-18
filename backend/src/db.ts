import { Pool } from "pg";
import crypto from "crypto";
import { openPublisherToken, sealPublisherToken } from "./ntfy";
import { validJrt, ticketzOrigin } from "./guards";

let pool: Pool;

export async function initDb() {
  pool = new Pool({
    host: process.env.DB_HOST || "postgres",
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER || "netpush_app",
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || "netpush"
  });

  pool.on("error", () => console.error("[netpush:db] conexão inativa perdida"));

  await pool.query(`
    CREATE TABLE IF NOT EXISTS companies (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      ticketz_company_id INT,
      token TEXT UNIQUE NOT NULL,
      ntfy_topic TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS companies_ticketz_id_unique ON companies (ticketz_company_id)
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS company_admins (
      id SERIAL PRIMARY KEY,
      company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL
    )
  `);

  await pool.query("ALTER TABLE company_admins ADD COLUMN IF NOT EXISTS session_version INT NOT NULL DEFAULT 0");

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      company_id INT REFERENCES companies(id),
      ticketz_user_id INT,
      name TEXT,
      queues INT[] DEFAULT '{}',
      is_admin BOOLEAN DEFAULT FALSE,
      notify_pending BOOLEAN DEFAULT TRUE,
      notify_open BOOLEAN DEFAULT TRUE,
      ntfy_token TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    ALTER TABLE companies ADD COLUMN IF NOT EXISTS ntfy_server_url TEXT,
      ADD COLUMN IF NOT EXISTS ntfy_publisher_ciphertext TEXT,
      ADD COLUMN IF NOT EXISTS managed BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS local_publisher TEXT,
      ADD COLUMN IF NOT EXISTS ticketz_credentials TEXT,
      ADD COLUMN IF NOT EXISTS webhook_config JSONB
  `);
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS ntfy_topic TEXT,
      ADD COLUMN IF NOT EXISTS ntfy_priority SMALLINT CHECK (ntfy_priority BETWEEN 1 AND 5),
      ADD COLUMN IF NOT EXISTS local_topic TEXT,
      ADD COLUMN IF NOT EXISTS pending_topic TEXT,
      ADD COLUMN IF NOT EXISTS notify_without_queue BOOLEAN NOT NULL DEFAULT FALSE
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      company_id INT REFERENCES companies(id),
      ticket_id INT,
      message TEXT,
      type TEXT,
      read BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // Chave/valor genérico. Hoje guarda o cookie jrt do Ticketz (refresh token,
  // 7 dias) para o netpush sobreviver a restarts sem refazer login.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // Seed opcional: cadastra automaticamente a empresa/usuário do Ticketz
  // (apenas se a tabela companies estiver vazia). Facilita a validação
  // ponta-a-ponta sem precisar popular o banco manualmente.
  const seedCompanyId = Number(process.env.TICKETZ_COMPANY_ID || 0);
  if (process.env.NETPUSH_AUTO_SEED === "true" && seedCompanyId > 0) {
    const countRes = await pool.query("SELECT COUNT(*)::int AS n FROM companies");
    if (countRes.rows[0].n === 0) {
      const companyToken =
        process.env.TICKETZ_COMPANY_TOKEN || crypto.randomBytes(16).toString("hex");
      const ntfyTopic = process.env.TICKETZ_NTFY_TOPIC || `netpush-c${seedCompanyId}`;
      const companyName = process.env.TICKETZ_COMPANY_NAME || `Empresa ${seedCompanyId}`;
      const seedUserId = Number(process.env.TICKETZ_SEED_USER_ID || 1);
      const seedUserName = process.env.TICKETZ_SEED_USER_NAME || "Admin Ticketz";

      const comp = await pool.query(
        "INSERT INTO companies (name, ticketz_company_id, token, ntfy_topic) VALUES ($1, $2, $3, $4) RETURNING *",
        [companyName, seedCompanyId, tokenDigest(companyToken), ntfyTopic]
      );
      const userToken = crypto.randomBytes(16).toString("hex");
      await pool.query(
        `INSERT INTO users
          (company_id, ticketz_user_id, name, queues, is_admin, notify_pending, notify_open, ntfy_token)
         VALUES ($1, $2, $3, $4, TRUE, TRUE, TRUE, $5)`,
        [comp.rows[0].id, seedUserId, seedUserName, "{}", userToken]
      );
      console.log(
        `[netpush:db] seed criado: empresa Ticketz ${seedCompanyId} + usuário Ticketz ${seedUserId}; credenciais omitidas dos logs`
      );
    }
  }

  // Migração idempotente. Só inicia a captura após proteger os dados antigos.
  await pool.query(`UPDATE companies SET token='sha256:' || encode(sha256(convert_to(token, 'UTF8')), 'hex')
    WHERE token !~ '^sha256:[0-9a-f]{64}$'`);
  const sessions = await pool.query(`SELECT key, value FROM meta
    WHERE (key='ticketz_jrt' OR starts_with(key,'ticketz_jrt:')) AND starts_with(value,'jrt=')`);
  for (const { key, value } of sessions.rows) {
    const encrypted = validJrt(value) ? sealSession(key, value) : null;
    await pool.query("UPDATE meta SET value=$1 WHERE key=$2 AND value=$3", [encrypted, key, value]);
  }
  console.log("Database initialized");
}

export function getPool() {
  return pool;
}

export function tokenDigest(token: string) {
  return "sha256:" + crypto.createHash("sha256").update(token).digest("hex");
}

export async function getCompanyByToken(token: string) {
  if (!token || token.length > 512) return null;
  const res = await pool.query("SELECT id FROM companies WHERE token = $1", [tokenDigest(token)]);
  return res.rows[0] || null;
}

export async function getUsersByCompany(companyId: number) {
  const res = await pool.query("SELECT * FROM users WHERE company_id = $1", [companyId]);
  return res.rows;
}

function sessionContext(key: string) {
  const origin = ticketzOrigin(process.env.TICKETZ_URL || "http://backend:3000");
  const email = key === "ticketz_jrt" ? process.env.TICKETZ_EMAIL : "";
  return JSON.stringify(["ticketz-session", origin, key, email]);
}

export function sealSession(key: string, cookie: string) {
  if (!validJrt(cookie)) throw new Error("Cookie inválido");
  return "v1:" + sealPublisherToken(0, sessionContext(key), cookie);
}

export function openSession(key: string, value: string | null): string | null {
  if (!value?.startsWith("v1:")) return null;
  const cookie = openPublisherToken(0, sessionContext(key), value.slice(3));
  return validJrt(cookie) ? cookie : null;
}

export async function getSession(key: string): Promise<string | null> {
  const res = await pool.query("SELECT value FROM meta WHERE key = $1", [key]);
  return openSession(key, res.rows[0]?.value);
}

export async function setSession(key: string, cookie: string) {
  const value = sealSession(key, cookie);
  await pool.query(
    `INSERT INTO meta (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, value]
  );
}
