import { openWebhook, sealWebhook, webhookSettings } from "./webhook";
import { validId } from "./guards";
import { configureTicketz, disconnectCompanyTicketz, ticketzCompanyStatus } from "./socket";
import { ensurePublisher, localSettings, manageReader, publicNtfy, removeLocalPublisher, removeLocalReader, switchServer } from "./managed";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import { Router, Request, Response, NextFunction } from "express";
import { getCompanyByToken, getPool, getUsersByCompany, tokenDigest } from "./db";

import { anonymousRead, configuredNtfyServer, defaultNtfyPriority, sealPublisherToken, userNtfyTopic, validNtfyPriority } from "./ntfy";
export const apiRouter = Router();
const sessionSecret = process.env.JWT_SECRET || "";
const panelEmail = (process.env.SUPERADMIN_EMAIL || "").trim().toLowerCase();
const panelPassword = process.env.SUPERADMIN_PASSWORD || "";
const loginEnabled = sessionSecret.length >= 32 && panelEmail && panelPassword && panelPassword !== "change-me";
const sessionOptions = { issuer: "netpush", audience: "netpush-panel" };
const cookieName = "__Host-netpush";
const cookieOptions = { httpOnly: true, secure: true, sameSite: "strict" as const, path: "/" };
const attemptsByEmail = new Map<string, number>();
// Um backend por instalação. Reiniciar encerra as sessões do painel.
const activeSessions = new Map<string, number>();
setInterval(() => {
  const now = Date.now();
  for (const [id, expires] of activeSessions) if (expires <= now) activeSessions.delete(id);
}, 60000).unref();
let loginAttempts = 0;
let attemptWindowEnd = 0;

function passwordKey(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => err ? reject(err) : resolve(key));
  });
}

function matchesSuperadminPassword(password: string) {
  const digest = (value: string) => crypto.createHash("sha256").update(value).digest();
  return crypto.timingSafeEqual(digest(password), digest(panelPassword));
}

function panelSession(req: Request) {
  if (!loginEnabled) return null;
  const token = req.headers.cookie?.split(";").map(c => c.trim())
    .find(c => c.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
  const sessionId = req.get("X-Netpush-Session");
  if (!token || !sessionId || !activeSessions.has(sessionId)) return null;
  try {
    const options = { ...sessionOptions, algorithms: ["HS256" as const], jwtid: sessionId };
    const claims = jwt.verify(token, sessionSecret, options);
    if (typeof claims === "string" || !claims.exp) return null;
    if (!req.headers.authorization) return claims;
    if (claims.role !== "superadmin" || claims.sub !== panelEmail || !req.headers.authorization.startsWith("Bearer ")) return null;
    const access = jwt.verify(req.headers.authorization.slice(7), sessionSecret, options);
    return typeof access !== "string" && access.role === "maintenance" && access.sub === panelEmail ? access : null;
  } catch {
    return null;
  }
}

apiRouter.get("/auth/me", async (req, res) => {
  const session = panelSession(req);
  res.set("Cache-Control", "no-store");
  if (session?.role === "superadmin" && session.sub === panelEmail) {
    return res.json({ email: panelEmail, role: "superadmin" });
  }
  if (session?.role !== "company_admin") return res.status(401).json({ error: "Entre no painel." });

  try {
    const { rows: [account] } = await getPool().query(
      "SELECT a.email, c.name FROM company_admins a JOIN companies c ON c.id=a.company_id WHERE a.id=$1 AND a.session_version=$2",
      [session.sub, session.version ?? 0]
    );
    if (!account) return res.status(401).json({ error: "Sessão expirada." });
    res.json({ email: account.email, role: "company_admin", companyName: account.name });
  } catch {
    res.status(503).json({ error: "Não foi possível consultar a sessão." });
  }
});

apiRouter.post("/auth/logout", (req, res) => {
  const session = panelSession(req);
  if (session?.jti) {
    activeSessions.delete(session.jti);
    res.clearCookie(cookieName, cookieOptions);
  }
  res.status(204).end();
});

apiRouter.post("/auth/login", async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!loginEnabled) return res.status(503).json({ error: "O acesso ao painel precisa ser configurado." });
  if (!req.is("application/json") || (req.get("Sec-Fetch-Site") && req.get("Sec-Fetch-Site") !== "same-origin")) {
    return res.status(403).json({ error: "Acesse pelo painel." });
  }
  const now = Date.now();
  if (now >= attemptWindowEnd) {
    loginAttempts = 0;
    attemptsByEmail.clear();
    attemptWindowEnd = now + 60_000;
  }
  if (loginAttempts >= 30) return res.status(429).json({ error: "Muitas tentativas. Aguarde um minuto." });
  loginAttempts++;
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = req.body?.password;
  const invalid = () => res.status(401).json({ error: "E-mail ou senha inválidos." });
  if (!email || email.length > 254 || typeof password !== "string" || password.length > 256) return invalid();
  const attempts = attemptsByEmail.get(email) ?? 0;
  if (attempts >= 6) return res.status(429).json({ error: "Muitas tentativas. Aguarde um minuto." });
  attemptsByEmail.set(email, attempts + 1);
  try {
    let role = "superadmin";
    let subject = email;
    let version: number | undefined;
    if (email === panelEmail) {
      if (!matchesSuperadminPassword(password)) return invalid();
    } else {
      const result = await getPool().query("SELECT id, password_hash, session_version FROM company_admins WHERE email = $1", [email]);
      const admin = result.rows[0];
      const [salt, hash] = admin?.password_hash.split(":") ?? ["netpush-login", "0".repeat(128)];
      const matches = crypto.timingSafeEqual(await passwordKey(password, salt), Buffer.from(hash, "hex"));
      if (!admin || !matches) return invalid();
      role = "company_admin";
      subject = String(admin.id);
      version = admin.session_version;
    }
    attemptsByEmail.delete(email);
    const sessionId = crypto.randomBytes(24).toString("hex");
    const token = jwt.sign({ role, version, jti: sessionId }, sessionSecret, {
      ...sessionOptions, subject, algorithm: "HS256", expiresIn: "8h"
    });
    activeSessions.set(sessionId, Date.now() + 8 * 3600_000);
    res.cookie(cookieName, token, cookieOptions).json({ sessionId, role });
  } catch {
    res.status(500).json({ error: "Falha ao iniciar a sessão." });
  }
});

function superadminOnly(req: Request, res: Response, next: NextFunction) {
  const session = panelSession(req);
  if (!session) return res.status(401).json({ error: "Entre no painel." });
  if (session.role !== "superadmin" || session.sub !== panelEmail || session.maintenance === true) {
    return res.status(403).json({ error: "Acesso exclusivo do superadmin." });
  }
  res.locals.expires = session.exp;
  res.locals.sessionId = session.jti;
  next();
}

apiRouter.get("/admin/companies", superadminOnly, async (_req, res) => {
  try {
    const result = await getPool().query(`
      SELECT c.id, c.name, c.ticketz_company_id, COUNT(a.id)::int AS admin_count
      FROM companies c LEFT JOIN company_admins a ON a.company_id = c.id
      GROUP BY c.id ORDER BY c.name
    `);
    res.json({ companies: result.rows.map(company => ({
      ...company, ticketz: ticketzCompanyStatus(company.ticketz_company_id)
    })) });
  } catch {
    res.status(500).json({ error: "Falha ao consultar as empresas." });
  }
});

apiRouter.put("/admin/companies/:companyId/ticketz", superadminOnly, async (req, res) => {
  const id = Number(req.params.companyId);
  const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
  const password = req.body?.password;
  if (!validId(id) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      email.length > 254 || typeof password !== "string" || !password || password.length > 256) {
    return res.status(400).json({ error: "Informe o e-mail e a senha da conta de integração do Ticketz." });
  }
  try {
    const { rows: [company] } = await getPool().query("SELECT ticketz_company_id FROM companies WHERE id=$1", [id]);
    if (!validId(company?.ticketz_company_id)) return res.status(404).json({ error: "Empresa do Ticketz não encontrada." });
    if (!await configureTicketz(id, company.ticketz_company_id, { email, password })) {
      return res.status(409).json({ error: "A conexão é gerenciada pelo .env ou está sendo configurada." });
    }
    res.json({ ok: true });
  } catch (err: any) {
    if ([400, 401, 403].includes(err?.response?.status) || err?.message?.startsWith("A credencial deve")) {
      return res.status(422).json({ error: "Confira o login e use um administrador desta empresa no Ticketz." });
    }
    res.status(502).json({ error: "Não foi possível configurar a conexão com o Ticketz." });
  }
});

apiRouter.put("/admin/companies/:companyId", superadminOnly, async (req, res) => {
  const companyId = Number(req.params.companyId);
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const { ticketzCompanyId, expectedTicketzCompanyId, adminId, adminEmail } = req.body ?? {};
  const editAdmin = adminId !== undefined || adminEmail !== undefined;
  const email = typeof adminEmail === "string" ? adminEmail.trim().toLowerCase() : "";
  if (!validId(companyId) || !name || name.length > 150 ||
      (ticketzCompanyId !== undefined && !validId(ticketzCompanyId))) {
    return res.status(400).json({ error: "Informe um nome e um ID Ticketz válidos." });
  }
  if (editAdmin && (!validId(adminId) || email.length > 254 || email === panelEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    return res.status(400).json({ error: "Selecione o administrador e informe um e-mail válido." });
  }
  const client = await getPool().connect().catch(() => null);
  if (!client) return res.status(500).json({ error: "Falha ao acessar o cadastro." });
  try {
    await client.query("BEGIN");
    const { rows: [current] } = await client.query(
      "SELECT ticketz_company_id FROM companies WHERE id=$1 FOR UPDATE", [companyId]
    );
    if (!current || (expectedTicketzCompanyId !== undefined && current.ticketz_company_id !== expectedTicketzCompanyId)) {
      await client.query("ROLLBACK");
      return res.status(current ? 409 : 404).json({ error: current ? "Vínculo alterado. Atualize a lista de empresas." : "Empresa não encontrada." });
    }
    const nextId = ticketzCompanyId ?? current.ticketz_company_id;
    const changed = nextId !== current.ticketz_company_id;
    if (editAdmin) {
      const updated = await client.query(`
        UPDATE company_admins SET session_version=session_version+CASE WHEN email<>$1 THEN 1 ELSE 0 END, email=$1
        WHERE company_id=$2 AND id=$3`, [email, companyId, adminId]);
      if (!updated.rowCount) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Administrador não encontrado nesta empresa." });
      }
    }
    const result = await client.query(`
      UPDATE companies SET name=$1, ticketz_company_id=$2,
        ticketz_credentials=CASE WHEN $3 THEN NULL ELSE ticketz_credentials END,
        webhook_config=CASE WHEN $3 AND webhook_config IS NOT NULL
          THEN jsonb_set(webhook_config, '{enabled}', 'false') ELSE webhook_config END
      WHERE id=$4 RETURNING id, name, ticketz_company_id`, [name, nextId, changed, companyId]);
    if (changed) {
      await client.query("UPDATE users SET notify_pending=false, notify_open=false WHERE company_id=$1", [companyId]);
    }
    await client.query("COMMIT");
    if (changed) disconnectCompanyTicketz(current.ticketz_company_id);
    res.json({ company: result.rows[0], ticketzChanged: changed });
  } catch (err: any) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (err.constraint === "companies_ticketz_id_unique") {
      return res.status(409).json({ error: "Este ID do Ticketz já está vinculado a outra empresa." });
    }
    if (err.code === "23505") return res.status(409).json({ error: "Esse e-mail já pertence a um administrador." });
    res.status(500).json({ error: "Falha ao atualizar a empresa." });
  } finally {
    client.release();
  }
});

apiRouter.delete("/admin/companies/:companyId", superadminOnly, async (req, res) => {
  const id = Number(req.params.companyId);
  if (!validId(id)) return res.status(400).json({ error: "Empresa inválida." });
  const client = await getPool().connect().catch(() => null);
  if (!client) return res.status(503).json({ error: "Banco indisponível. Tente novamente." });
  try {
    await client.query("BEGIN");
    const { rows: [company] } = await client.query(
      "SELECT id, ticketz_company_id, managed, local_publisher FROM companies WHERE id=$1 FOR UPDATE", [id]
    );
    if (!company) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Empresa não encontrada." });
    }
    const { rows: users } = await client.query(
      "SELECT id, local_topic, pending_topic FROM users WHERE company_id=$1 FOR UPDATE", [id]
    );
    for (const user of users) await removeLocalReader(id, user);
    if (company.local_publisher || (company.managed && publicNtfy)) await removeLocalPublisher(id);
    await client.query("DELETE FROM notifications WHERE company_id=$1", [id]);
    await client.query("DELETE FROM users WHERE company_id=$1", [id]);
    await client.query("DELETE FROM meta WHERE key LIKE $1", [`ticketz_jrt:${company.ticketz_company_id}:%`]);
    await client.query("DELETE FROM companies WHERE id=$1", [id]);
    await client.query("COMMIT");
    disconnectCompanyTicketz(company.ticketz_company_id);
    res.json({ ok: true });
  } catch {
    await client.query("ROLLBACK").catch(() => undefined);
    res.status(503).json({ error: "A exclusão não foi concluída. Tente novamente." });
  } finally {
    client.release();
  }
});

apiRouter.post("/admin/companies/:companyId/access", superadminOnly, async (req, res) => {
  const companyId = Number(req.params.companyId);
  if (!validId(companyId)) return res.status(400).json({ error: "Empresa inválida." });
  try {
    const result = await getPool().query("SELECT id FROM companies WHERE id = $1", [companyId]);
    if (!result.rowCount) return res.status(404).json({ error: "Empresa não encontrada." });
    const token = jwt.sign({ role: "maintenance", jti: res.locals.sessionId, companyId, exp: Math.min(res.locals.expires, Math.floor(Date.now() / 1000) + 3600) }, sessionSecret, {
      ...sessionOptions, subject: panelEmail, algorithm: "HS256"
    });
    res.set("Cache-Control", "no-store").json({ token, companyId });
  } catch {
    res.status(500).json({ error: "Falha ao abrir o modo de manutenção." });
  }
});

// A integração de histórico só guarda o resumo do token. A nova chave aparece uma vez.
apiRouter.post("/admin/companies/:companyId/history-token", superadminOnly, async (req, res) => {
  const id = Number(req.params.companyId);
  if (!validId(id) || req.body?.confirm !== true) return res.status(400).json({ error: "Confirme a troca." });
  try {
    const token = crypto.randomBytes(32).toString("hex");
    const result = await getPool().query("UPDATE companies SET token=$1 WHERE id=$2", [tokenDigest(token), id]);
    if (!result.rowCount) return res.status(404).json({ error: "Empresa não encontrada." });
    res.json({ token });
  } catch {
    res.status(503).json({ error: "Falha ao trocar o token." });
  }
});

apiRouter.get("/admin/companies/:companyId/admins", superadminOnly, async (req, res) => {
  const companyId = Number(req.params.companyId);
  if (!validId(companyId)) return res.status(400).json({ error: "Empresa inválida." });
  try {
    const result = await getPool().query(
      "SELECT id, email FROM company_admins WHERE company_id = $1 ORDER BY email", [companyId]
    );
    res.json({ admins: result.rows });
  } catch {
    res.status(500).json({ error: "Falha ao consultar administradores." });
  }
});

apiRouter.delete("/admin/companies/:companyId/admins/:adminId", superadminOnly, async (req, res) => {
  const companyId = Number(req.params.companyId);
  const adminId = Number(req.params.adminId);
  if (!validId(companyId) || !validId(adminId)) return res.status(400).json({ error: "Administrador inválido." });
  try {
    const result = await getPool().query("DELETE FROM company_admins WHERE company_id=$1 AND id=$2", [companyId, adminId]);
    if (!result.rowCount) return res.status(404).json({ error: "Administrador não encontrado nesta empresa." });
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: "Falha ao excluir o administrador." });
  }
});

async function hashPassword(password: string) {
  const salt = crypto.randomBytes(16).toString("hex");
  return salt + ":" + (await passwordKey(password, salt)).toString("hex");
}

apiRouter.put("/admin/companies/:companyId/admins/:adminId/password", superadminOnly, async (req, res) => {
  const companyId = Number(req.params.companyId);
  const adminId = Number(req.params.adminId);
  const password = req.body?.password;
  if (!validId(companyId) || !validId(adminId) || typeof password !== "string" ||
      password.length < 6 || password.length > 256 || !password.trim()) {
    return res.status(400).json({ error: "Selecione o administrador e informe uma senha de 6 a 256 caracteres." });
  }
  try {
    const result = await getPool().query(
      "UPDATE company_admins SET password_hash = $1, session_version = session_version + 1 WHERE company_id = $2 AND id = $3",
      [await hashPassword(password), companyId, adminId]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Administrador não encontrado nesta empresa." });
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: "Falha ao alterar a senha." });
  }
});

apiRouter.post("/admin/companies", superadminOnly, async (req, res) => {
  const { companyId, ticketzCompanyId, adminPassword, useTicketzLogin, ticketzEmail, ticketzPassword } = req.body ?? {};
  if (useTicketzLogin || (ticketzEmail !== undefined || ticketzPassword !== undefined) && (
      companyId !== undefined || typeof ticketzEmail !== "string" || ticketzEmail.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ticketzEmail) || typeof ticketzPassword !== "string" ||
      !ticketzPassword || ticketzPassword.length > 256 || ticketzPassword === adminPassword)) {
    return res.status(400).json({ error: "Use credenciais separadas para a integração netpush no Ticketz." });
  }
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const email = typeof req.body?.adminEmail === "string" ? req.body.adminEmail.trim().toLowerCase() : "";
  if ((companyId === undefined && (!validId(ticketzCompanyId) || !name || name.length > 150)) ||
      (companyId !== undefined && !validId(companyId)) || email === panelEmail ||
      email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof adminPassword !== "string" || adminPassword.length < 6 || adminPassword.length > 256 || !adminPassword.trim()) {
    return res.status(400).json({ error: "Informe empresa, ID do Ticketz e um administrador com e-mail próprio e senha de 6 a 256 caracteres." });
  }
  async function connectRegisteredCompany(id: number, ticketzCompanyId: number) {
    if (!ticketzEmail) return undefined;
    if (ticketzCompanyStatus(ticketzCompanyId).fromEnv) return "fromEnv";
    try {
      return await configureTicketz(id, ticketzCompanyId, { email: ticketzEmail, password: ticketzPassword }) ? "configured" : "pending";
    } catch (err: any) {
      return [400, 401, 403].includes(err?.response?.status) || err?.message?.startsWith("A credencial deve")
        ? "invalid" : "pending";
    }
  }
  try {
    const hash = await hashPassword(adminPassword);
    if (companyId !== undefined) {
      const client = await getPool().connect();
      try {
        await client.query("BEGIN");
        const company = await client.query("SELECT id FROM companies WHERE id=$1 FOR UPDATE", [companyId]);
        if (!company.rowCount) {
          await client.query("ROLLBACK");
          return res.status(404).json({ error: "Confira a empresa selecionada." });
        }
        const existing = await client.query("SELECT id FROM company_admins WHERE company_id=$1 LIMIT 1", [companyId]);
        if (existing.rowCount) {
          await client.query("ROLLBACK");
          return res.status(409).json({ error: "Esta empresa já tem administrador. Use Editar para trocar o e-mail ou Alterar senha para recuperar o acesso." });
        }
        await client.query("INSERT INTO company_admins (company_id,email,password_hash) VALUES ($1,$2,$3)",
          [companyId, email, hash]);
        await client.query("COMMIT");
        return res.status(201).json({ ok: true });
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    }
    const result = await getPool().query(`
      WITH company AS (
        INSERT INTO companies (name, ticketz_company_id, token, ntfy_topic, managed)
        VALUES ($1, $2, $3, $4, $7)
        RETURNING id, name, ticketz_company_id
      ), account AS (
        INSERT INTO company_admins (company_id, email, password_hash)
        SELECT id, $5, $6 FROM company RETURNING id
      )
      SELECT company.* FROM company CROSS JOIN account
    `, [name, ticketzCompanyId, tokenDigest(crypto.randomBytes(32).toString("hex")),
      `netpush-c${ticketzCompanyId}`, email, hash, !!publicNtfy]);
    const company = result.rows[0];
    const [pending, ticketzResult] = await Promise.all([
      publicNtfy ? ensurePublisher(company.id).then(() => false, () => true) : false,
      connectRegisteredCompany(company.id, company.ticketz_company_id)
    ]);
    res.status(201).json({ company, pending, ticketzResult });
  } catch (err: any) {
    if (err.constraint === "companies_ticketz_id_unique") return res.status(409).json({ error: "ID Ticketz já cadastrado. Selecione a empresa existente." });
    if (err.code === "23505") return res.status(409).json({ error: "Esse e-mail já pertence a um administrador." });
    res.status(500).json({ error: "Falha ao cadastrar empresa e administrador." });
  }
});

// Middleware: resolve company from Bearer token
async function authMiddleware(req: Request, res: Response, next: any) {
  const auth = req.headers.authorization;
  const token = auth?.startsWith("Bearer ") ? auth.slice(7) : "";
  try {
    const session = panelSession(req);
    if (session?.role === "maintenance" && session.sub === panelEmail) {
      const maintenanceCompanyId = Number(session.companyId);
      const company = validId(maintenanceCompanyId)
        ? (await getPool().query("SELECT * FROM companies WHERE id = $1", [maintenanceCompanyId])).rows[0]
        : null;
      if (!company) return res.status(401).json({ error: "Sessão de manutenção expirada." });
      (req as any).company = company;
      return next();
    }
    if (session && session.role !== "company_admin") {
      return res.status(403).json({ error: "Entre como administrador da empresa." });
    }
    const company = session
      ? (await getPool().query(
          "SELECT c.* FROM companies c JOIN company_admins a ON a.company_id = c.id WHERE a.id = $1 AND a.session_version = $2",
          [session.sub, session.version ?? 0]
        )).rows[0]
      : token && !req.get("X-Netpush-Session") ? await getCompanyByToken(token) : null;
    if (!company) return res.status(401).json({ error: "Invalid token" });
    (req as any).company = company;
    next();
  } catch {
    res.status(500).json({ error: "Falha ao consultar a empresa." });
  }
}

apiRouter.get("/health", (_req, res) => res.json({ ok: true, service: "netpush" }));

// NOTIFICAÇÕES - AUTENTICAÇÃO POR EMPRESA (Bearer)
apiRouter.get("/notifications", authMiddleware, async (req: Request, res: Response) => {
  try {
    const company = (req as any).company;
    const limit = Number(req.query.limit || 50);
    const offset = Number(req.query.offset || 0);
    if (!validId(limit) || limit > 200 || !Number.isInteger(offset) || offset < 0 || offset > 1000000) {
      return res.status(400).json({ error: "Paginação inválida." });
    }
    const pool = getPool();
    const result = await pool.query(
      "SELECT * FROM notifications WHERE company_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3",
      [company.id, limit, offset]
    );
    res.json({ notifications: result.rows, total: result.rowCount });
  } catch {
    res.status(503).json({ error: "Operação indisponível." });
  }
});

apiRouter.post("/notifications/read", authMiddleware, async (req: Request, res: Response) => {
  try {
    const company = (req as any).company;
    const ids: number[] = req.body?.ids || [];
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(validId)) return res.status(400).json({ error: "ids required" });
    const pool = getPool();
    await pool.query(
      "UPDATE notifications SET read = TRUE WHERE company_id = $1 AND id = ANY($2)",
      [company.id, ids]
    );
    res.json({ ok: true });
  } catch {
    res.status(503).json({ error: "Operação indisponível." });
  }
});

// A credencial de integração dá acesso ao histórico. Cadastros exigem sessão do painel.
apiRouter.use(["/users", "/company"], (req, res, next) => {
  const session = panelSession(req);
  if (session?.role !== "company_admin" && session?.role !== "maintenance") {
    return res.status(401).json({ error: "Entre como administrador da empresa." });
  }
  next();
});

apiRouter.get("/users", authMiddleware, async (req: Request, res: Response) => {
  const company = (req as any).company;
  try {
    res.json({ users: (await getUsersByCompany(company.id)).map(({ id, name }) => ({ id, name })) });
  } catch {
    res.status(500).json({ error: "Falha ao consultar usuários." });
  }
});

apiRouter.delete("/users/:userId", authMiddleware, async (req, res) => {
  const { id: companyId } = (req as any).company;
  const id = Number(req.params.userId);
  if (!validId(id)) return res.status(400).json({ error: "Usuário inválido." });
  const client = await getPool().connect().catch(() => null);
  if (!client) return res.status(503).json({ error: "Banco indisponível. Tente novamente." });
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM companies WHERE id=$1 FOR UPDATE", [companyId]);
    const { rows: [user] } = await client.query(
      "SELECT id, local_topic, pending_topic FROM users WHERE id=$1 AND company_id=$2 FOR UPDATE", [id, companyId]
    );
    if (!user) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Usuário não encontrado nesta empresa." });
    }
    await removeLocalReader(companyId, user);
    await client.query("DELETE FROM users WHERE id=$1 AND company_id=$2", [id, companyId]);
    await client.query("COMMIT");
    res.json({ ok: true });
  } catch {
    await client.query("ROLLBACK").catch(() => undefined);
    res.status(503).json({ error: "A exclusão não foi concluída. Tente novamente." });
  } finally {
    client.release();
  }
});

apiRouter.post("/users", authMiddleware, async (req, res) => {
  const company = (req as any).company;
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const { ticketzUserId, isAdmin } = req.body ?? {};
  if (!name || name.length > 150 || !validId(ticketzUserId) || typeof isAdmin !== "boolean") {
    return res.status(400).json({ error: "Informe o nome e o ID do usuário no Ticketz." });
  }
  const client = await getPool().connect().catch(() => null);
  if (!client) return res.status(500).json({ error: "Falha ao acessar o cadastro." });
  let user: { id: number; name: string };
  let managed: boolean;
  try {
    await client.query("BEGIN");
    const locked = await client.query("SELECT managed FROM companies WHERE id = $1 FOR UPDATE", [company.id]);
    const existing = await client.query(
      "SELECT id FROM users WHERE company_id = $1 AND ticketz_user_id = $2",
      [company.id, ticketzUserId]
    );
    if (existing.rowCount) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Esse usuário do Ticketz já está cadastrado na empresa." });
    }
    const result = await client.query(`
      INSERT INTO users (company_id, ticketz_user_id, name, is_admin, ntfy_token)
      VALUES ($1, $2, $3, $4, $5) RETURNING id, name
    `, [company.id, ticketzUserId, name, isAdmin, crypto.randomBytes(16).toString("hex")]);
    user = result.rows[0];
    managed = locked.rows[0].managed;
    await client.query("COMMIT");
  } catch {
    await client.query("ROLLBACK").catch(() => undefined);
    return res.status(500).json({ error: "Falha ao cadastrar o usuário." });
  } finally {
    client.release();
  }
  const local = managed ? await manageReader(company.id, user.id, "create").catch(() => null) : undefined;
  res.status(201).json({ user, local });
});

// Este endpoint usava (req as any).company sem authMiddleware — bug corrigido.
apiRouter.get("/users/me", authMiddleware, async (req: Request, res: Response) => {
  try {
    const company = (req as any).company;
    const userId = Number(req.query.userId || 0);
    if (!validId(userId)) return res.status(400).json({ error: "userId required" });
    const pool = getPool();
    const result = await pool.query("SELECT id, name, ntfy_token FROM users WHERE company_id = $1 AND id = $2", [company.id, userId]);
    if (!result.rows.length) return res.status(404).json({ error: "User not found" });
    res.json({ user: result.rows[0] });
  } catch {
    res.status(503).json({ error: "Operação indisponível." });
  }
});

apiRouter.post("/users/:userId/tokens", authMiddleware, async (req: Request, res: Response) => {
  try {
    const company = (req as any).company;
    const pool = getPool();
    if (!validId(Number(req.params.userId))) return res.status(400).json({ error: "Usuário inválido." });
    const newToken = crypto.randomBytes(16).toString("hex");
    await pool.query(
      "UPDATE users SET ntfy_token = $1 WHERE id = $2 AND company_id = $3",
      [newToken, Number(req.params.userId), company.id]
    );
    res.json({ ntfy_token: newToken });
  } catch {
    res.status(503).json({ error: "Operação indisponível." });
  }
});

function notificationPreferences(user: {
  ntfy_priority: number | null;
  queues: number[] | null;
  notify_pending: boolean | null;
  notify_open: boolean | null;
  is_admin: boolean | null;
  notify_without_queue: boolean;
}) {
  return {
    queues: user.queues ?? [],
    ntfyPriority: user.ntfy_priority,
    notifyPending: user.notify_pending === true,
    notifyOpen: user.notify_open === true,
    isAdmin: user.is_admin === true,
    notifyWithoutQueue: user.is_admin === true && user.notify_without_queue === true
  };
}

function ntfySettings(company: { id: number; managed: boolean; ntfy_topic: string }, user: any) {
  return {
    local: localSettings(company.id, user),
    topic: company.managed ? user.local_topic || "" : userNtfyTopic(company.ntfy_topic, user),
    custom: !company.managed && user.ntfy_topic != null,
    preferences: notificationPreferences(user)
  };
}

apiRouter.get("/company/webhook", authMiddleware, (req, res) => {
  const company = (req as any).company;
  try {
    res.json({ webhook: company.webhook_config ? openWebhook(company.id, company.webhook_config) : null });
  } catch {
    res.status(503).json({ error: "Não foi possível ler a configuração do webhook." });
  }
});

apiRouter.put("/company/webhook", authMiddleware, async (req, res) => {
  const company = (req as any).company;
  const settings = webhookSettings(req.body);
  if (!settings) {
    return res.status(400).json({ error: "Informe um endereço HTTPS válido, os IDs das filas e pelo menos um status para ativar." });
  }
  try {
    const result = await getPool().query(
      "UPDATE companies SET webhook_config=$1 WHERE id=$2 AND ticketz_company_id IS NOT DISTINCT FROM $3",
      [sealWebhook(company.id, settings), company.id, company.ticketz_company_id]
    );
    if (!result.rowCount) return res.status(409).json({ error: "O vínculo com o Ticketz mudou. Reabra a página." });
    res.json({ webhook: settings });
  } catch {
    res.status(503).json({ error: "Não foi possível salvar o webhook." });
  }
});

apiRouter.get("/company/ntfy", authMiddleware, (req, res) => {
  const company = (req as any).company;
  res.json({
    defaultPriority: defaultNtfyPriority(),
    serverUrl: company.ntfy_server_url, hasToken: company.ntfy_publisher_ciphertext != null,
    managed: company.managed, localUrl: publicNtfy, publisherReady: !!company.local_publisher
  });
});

apiRouter.put("/company/ntfy/mode", authMiddleware, async (req, res) => {
  const company = (req as any).company;
  const managed = req.body?.managed;
  if (typeof managed !== "boolean" || (managed && !publicNtfy)) {
    return res.status(400).json({ error: "Modo de envio inválido." });
  }
  try {
    if (!await switchServer(company.id, managed)) {
      return res.status(409).json({ error: "Prepare a conta local de todos os usuários antes de ativar." });
    }
    res.json({ ok: true });
  } catch {
    res.status(503).json({ error: "Servidor indisponível. Tente ativar novamente." });
  }
});

apiRouter.post("/users/:userId/ntfy/local", authMiddleware, async (req, res) => {
  const company = (req as any).company;
  const id = Number(req.params.userId);
  const action = req.body?.action;
  if (!validId(id) || !["create", "password", "rotate"].includes(action) || !publicNtfy || req.body?.topic !== undefined) {
    return res.status(400).json({ error: "Operação inválida." });
  }
  try {
    const result = await manageReader(company.id, id, action, req.body?.previous);
    if (!result) return res.status(409).json({ error: "Confira o usuário e recarregue o tópico." });
    res.json(result);
  } catch {
    res.status(503).json({ error: "Falha ao configurar a conta. Repita a operação." });
  }
});

apiRouter.put("/company/ntfy", authMiddleware, async (req, res) => {
  const company = (req as any).company;
  if (company.managed) return res.status(409).json({ error: "Servidor gerenciado pelo Netpush." });
  const serverUrl = typeof req.body?.serverUrl === "string" ? configuredNtfyServer(req.body.serverUrl) : null;
  const token = req.body?.publisherToken;
  if (!serverUrl) {
    return res.status(400).json({ error: "Informe a URL base HTTPS do ntfy da empresa, sem caminho." });
  }
  if (token !== undefined && (typeof token !== "string" || !/^tk_[A-Za-z0-9_-]{29}$/.test(token))) {
    return res.status(400).json({ error: "Informe o token de publicação gerado pelo ntfy." });
  }
  const changed = company.ntfy_server_url !== serverUrl;
  const allowAnonymous = req.body?.allowAnonymous === true;
  if (allowAnonymous && token) return res.status(400).json({ error: "Escolha uma forma de publicação." });
  if (!token && !allowAnonymous && (changed || !company.ntfy_publisher_ciphertext)) {
    return res.status(400).json({ error: "Informe um token para este servidor ou confirme o uso sem credencial." });
  }
  try {
    const encrypted = token ? sealPublisherToken(company.id, serverUrl, token)
      : allowAnonymous ? null : company.ntfy_publisher_ciphertext;
    const result = await getPool().query(
      `UPDATE companies SET ntfy_server_url = $1, ntfy_publisher_ciphertext = $2
       WHERE id = $3 AND NOT managed AND ntfy_server_url IS NOT DISTINCT FROM $4
       AND ntfy_publisher_ciphertext IS NOT DISTINCT FROM $5`,
      [serverUrl, encrypted, company.id, company.ntfy_server_url, company.ntfy_publisher_ciphertext]
    );
    if (!result.rowCount) return res.status(409).json({ error: "Configuração alterada. Recarregue o painel." });
    res.json({ serverUrl, hasToken: encrypted != null });
  } catch {
    res.status(500).json({ error: "Falha ao salvar o servidor ntfy da empresa." });
  }
});

apiRouter.get("/users/:userId/ntfy/access", authMiddleware, async (req, res) => {
  const company = (req as any).company;
  const userId = Number(req.params.userId);
  if (!validId(userId) || (!company.managed && !company.ntfy_server_url)) {
    return res.status(400).json({ error: "Selecione o usuário e salve o servidor primeiro." });
  }
  try {
    const result = await getPool().query("SELECT id, ntfy_token, ntfy_topic, local_topic FROM users WHERE id=$1 AND company_id=$2", [userId, company.id]);
    if (!result.rowCount) return res.status(404).json({ error: "Usuário não encontrado." });
    const topic = company.managed ? result.rows[0].local_topic : userNtfyTopic(company.ntfy_topic, result.rows[0]);
    res.json({ access: await anonymousRead(company.ntfy_server_url, topic, company.managed) });
  } catch {
    res.status(500).json({ error: "Falha ao consultar o acesso." });
  }
});

apiRouter.get("/users/:userId/ntfy", authMiddleware, async (req, res) => {
  const company = (req as any).company;
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId) || userId < 1 || userId > 2147483647) {
    return res.status(400).json({ error: "Usuário inválido." });
  }
  try {
    const result = await getPool().query("SELECT * FROM users WHERE id = $1 AND company_id = $2", [userId, company.id]);
    if (!result.rows[0]) return res.status(404).json({ error: "Usuário não encontrado." });
    res.json(ntfySettings(company, result.rows[0]));
  } catch {
    res.status(500).json({ error: "Falha ao consultar configuração." });
  }
});

apiRouter.put("/users/:userId/ntfy", authMiddleware, async (req, res) => {
  const company = (req as any).company;
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId) || userId < 1 || userId > 2147483647) {
    return res.status(400).json({ error: "Usuário inválido." });
  }
  if (company.managed) return res.status(409).json({ error: "O tópico gerenciado é gerado pelo Netpush." });
  const reset = req.body?.topic === null;
  const topic = typeof req.body?.topic === "string" ? req.body.topic.trim() : "";
  if (!reset && (!/^[a-zA-Z0-9_-]{1,64}$/.test(topic) || ["docs","static","file","app","metrics","account","settings","signup","login","v1"].includes(topic))) {
    return res.status(400).json({ error: "Informe um tópico de até 64 caracteres (letras, números, _ ou -)." });
  }
  try {
    const result = await getPool().query(
      "UPDATE users SET ntfy_topic = $1 WHERE id = $2 AND company_id = $3 RETURNING *",
      [reset ? null : topic, userId, company.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: "Usuário não encontrado." });
    res.json(ntfySettings(company, result.rows[0]));
  } catch {
    res.status(500).json({ error: "Falha ao salvar configuração." });
  }
});

apiRouter.put("/users/:userId/notification-preferences", authMiddleware, async (req, res) => {
  const company = (req as any).company;
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId) || userId < 1 || userId > 2147483647) {
    return res.status(400).json({ error: "Usuário inválido." });
  }
  const { queues, notifyPending, notifyOpen, isAdmin, notifyWithoutQueue, ntfyPriority } = req.body ?? {};
  if (ntfyPriority != null && !validNtfyPriority(ntfyPriority)) {
    return res.status(400).json({ error: "Escolha o padrão da instalação ou uma prioridade inteira de 1 a 5." });
  }
  if (!Array.isArray(queues) || queues.length > 500 ||
      !queues.every(id => Number.isInteger(id) && id > 0 && id <= 2147483647) ||
      typeof notifyPending !== "boolean" || typeof notifyOpen !== "boolean" ||
      (isAdmin !== undefined && typeof isAdmin !== "boolean") ||
      (notifyWithoutQueue !== undefined && typeof notifyWithoutQueue !== "boolean") ||
      (isAdmin === false && notifyWithoutQueue === true)) {
    return res.status(400).json({ error: "Informe IDs de fila válidos e as preferências de status." });
  }
  try {
    const result = await getPool().query(
      `UPDATE users SET queues = $1, notify_pending = $2, notify_open = $3,
         is_admin = COALESCE($6, is_admin, false),
         notify_without_queue = COALESCE($6, is_admin, false) AND COALESCE($7, notify_without_queue),
         ntfy_priority = CASE WHEN $8 THEN $9::smallint ELSE ntfy_priority END
       WHERE id = $4 AND company_id = $5
       RETURNING queues, notify_pending, notify_open, is_admin, notify_without_queue, ntfy_priority`,
      [[...new Set(queues)], notifyPending, notifyOpen, userId, company.id, isAdmin ?? null, notifyWithoutQueue ?? null,
       ntfyPriority !== undefined, ntfyPriority ?? null]
    );
    if (!result.rows[0]) return res.status(404).json({ error: "Usuário não encontrado." });
    res.json(notificationPreferences(result.rows[0]));
  } catch {
    res.status(500).json({ error: "Falha ao salvar preferências." });
  }
});
