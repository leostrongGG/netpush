import { authorized, validId, validTopic } from './guards.mjs'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const key = process.env.PROVISION_KEY
if (!key || key.length < 32) throw new Error('PROVISION_KEY ausente')

async function cli(args, password) {
  const env = {
    NTFY_DATABASE_URL: process.env.NTFY_DATABASE_URL,
    NTFY_AUTH_DEFAULT_ACCESS: 'deny-all',
    ...(password && { NTFY_PASSWORD: password })
  }
  const result = await run('/usr/local/bin/ntfy', args, { env, shell: false, timeout: 6000, maxBuffer: 256 * 1024 })
  return result.stdout + result.stderr
}

async function ensureUser(name, password) {
  try {
    await cli(['access', name])
    return false
  } catch (err) {
    if (!(err.stderr + err.stdout).includes('user ' + name + ' does not exist')) throw err
  }
  await cli(['user', 'add', name], password)
  return true
}

async function deleteUser(name) {
  try {
    await cli(['user', 'del', name])
    return true
  } catch (err) {
    if (!(err.stderr + err.stdout).includes('user ' + name + ' does not exist')) throw err
    return false
  }
}

async function provision({ action, company, user, topic, previous }) {
  if (!validId(company)) throw new Error()
  const writer = 'np-c' + company + '-push'
  if (action === 'delete-publisher') {
    await deleteUser(writer)
    return {}
  }
  const password = randomBytes(20).toString('base64url')
  if (action === 'publisher') {
    await ensureUser(writer, password)
    // Recupera o mesmo token ao repetir uma operação interrompida.
    const existing = await cli(['token', 'list', writer])
    const pattern = /\btk_[A-Za-z0-9_-]{29}\b/
    const token = existing.match(pattern)?.[0] ??
      (await cli(['token', 'add', '--label=Netpush', writer])).match(pattern)?.[0]
    if (!token) throw new Error()
    return { token }
  }
  if (!validId(user)) throw new Error()
  const reader = 'np-c' + company + '-u' + user
  if (action === 'delete-reader') {
    if (!Array.isArray(topic) || topic.length > 2 || !topic.every(validTopic)) throw new Error()
    // O publicador pode já ter sido removido numa tentativa anterior.
    for (const name of new Set(topic)) {
      try {
        await cli(['access', '--reset', writer, name])
      } catch (err) {
        if (!(err.stderr + err.stdout).includes('user ' + writer + ' does not exist')) throw err
      }
    }
    await deleteUser(reader)
    return {}
  }
  if (action === 'password') {
    await cli(['user', 'change-pass', reader], password)
    return { password }
  }
  if (action !== 'reader' || !validTopic(topic) || (previous != null && !validTopic(previous))) throw new Error()
  const created = await ensureUser(reader, password)
  if (!created && !previous) await cli(['user', 'change-pass', reader], password)
  await cli(['access', writer, topic, 'wo'])
  await cli(['access', reader, topic, 'ro'])
  if (previous && previous !== topic) {
    await cli(['access', '--reset', writer, previous])
    await cli(['access', '--reset', reader, previous])
  }
  return { reader, ...(created || !previous ? { password } : {}) }
}

// Serializa as alterações da CLI. Apenas o backend conhece a chave desta rede.
let queue = Promise.resolve()
let waiting = 0
createServer({ requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Type', 'application/json')
  if (req.method !== 'POST' || req.url !== '/' || !authorized(req.headers.authorization, key)) {
    return res.writeHead(403).end('{}')
  }
  try {
    let body = ''
    for await (const chunk of req) {
      body += chunk
      if (body.length > 1024) throw new Error()
    }
    const data = JSON.parse(body)
    if (waiting >= 16) return res.writeHead(503).end('{}')
    waiting++
    const job = queue.then(() => provision(data)).finally(() => { waiting-- })
    queue = job.catch(() => {})
    res.end(JSON.stringify(await job))
  } catch (err) {
    console.error('Falha no provisionamento ntfy')
    res.writeHead(503).end('{}')
  }
}).listen(8080)
