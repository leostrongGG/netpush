// Executado somente por testar_seguranca.py, sem DNS externo ou volumes de produção.
const assert = require('node:assert/strict')
const { randomUUID, createHash } = require('node:crypto')
const { EventEmitter, once } = require('node:events')
const express = require('express')
const db = require('./dist/db')
const ntfy = require('./dist/ntfy')
// Simula apenas o Ticketz. As publicações ao ntfy e o acesso ao banco são reais.
const axios = require('axios')
const adapter = axios.defaults.adapter
axios.defaults.adapter = async config => {
  assert.equal(config.baseURL, 'http://backend:3000')
  assert.equal(config.url, '/auth/login')
  return {status:200, headers:{}, data:{user:{id:1, companyId:22, profile:'admin'}, token:'fixture'}}
}
const ticketz = require('./dist/socket')
axios.defaults.adapter = adapter
const socket = new EventEmitter()
socket.disconnect = () => {}
require('socket.io-client').io = () => socket
const { apiRouter } = require('./dist/api')

async function main() {
  assert.equal(process.env.SUPERADMIN_EMAIL, 'admin@example.test')
  await db.initDb()
  const legacy = randomUUID()
  await db.getPool().query("INSERT INTO meta(key,value) VALUES('ticketz_jrt','jrt=fixture')")
  await db.getPool().query("INSERT INTO companies (name,token,ntfy_topic) VALUES ('fixture',$1,'sample')", [legacy])
  await db.getPool().end()
  await db.initDb()
  assert.equal(await db.getSession('ticketz_jrt'), 'jrt=fixture')
  assert.equal((await db.getPool().query("SELECT count(*)::int n FROM meta WHERE starts_with(value,'jrt=')")).rows[0].n, 0)
  assert.ok(await db.getCompanyByToken(legacy))
  assert.equal(await db.getCompanyByToken(db.tokenDigest(legacy)), null)
  console.log('Migração de cookies e tokens confirmada.')

  const server = express().use(express.json(), apiRouter).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  async function api(path, headers, body, expected = 200, method = body ? 'POST' : 'GET') {
    const response = await fetch(url + path, {
      headers: {...headers, 'Content-Type':'application/json'}, method, body: JSON.stringify(body)
    })
    assert.equal(response.status, expected, method + ' ' + path + ' retornou ' + response.status)
    if (response.status === 204) return
    const result = await response.json()
    if (path !== '/auth/login') return result
    const cookie = response.headers.get('set-cookie')
    for (const flag of ['__Host-netpush=', 'Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/']) assert.ok(cookie.includes(flag))
    assert.equal(result.token, undefined)
    return { Cookie:cookie.split(';')[0], 'X-Netpush-Session':result.sessionId }
  }
  const root = await api('/auth/login', {}, {email:process.env.SUPERADMIN_EMAIL, password:process.env.SUPERADMIN_PASSWORD})
  await api('/auth/me', {}, undefined, 401)
  assert.deepEqual(await api('/auth/me', root), {email:process.env.SUPERADMIN_EMAIL, role:'superadmin'})
  await api('/admin/companies', { Cookie:root.Cookie }, undefined, 401)
  await api('/admin/companies', { 'X-Netpush-Session':root['X-Netpush-Session'] }, undefined, 401)
  const adminEmail = 'company@example.test', adminPassword = randomUUID()
  const registration = {name:"Cia D'Água", adminEmail, adminPassword, ticketzCompanyId:21}
  await api('/admin/companies', root, {...registration, useTicketzLogin:true}, 400)
  const { company, pending } = await api('/admin/companies', root, registration, 201)
  assert.equal(pending, false)
  assert.equal(company.name, registration.name)
  const path = '/admin/companies/' + company.id
  const admin = await api('/auth/login', {}, {email:adminEmail, password:adminPassword})
  assert.deepEqual(await api('/auth/me', admin), {email:adminEmail, role:'company_admin', companyName:company.name})
  await api('/admin/companies', admin, undefined, 403)
  const access = await api(path + '/access', root, {})
  const maintenance = {...root, Authorization:'Bearer ' + access.token}
  await api('/admin/companies', maintenance, undefined, 403)
  await api('/users', {Authorization:maintenance.Authorization}, undefined, 401)
  await api('/users', {...admin, Authorization:maintenance.Authorization}, undefined, 401)
  const {token} = await api(path + '/history-token', root, {confirm:true})
  const history = {Authorization:'Bearer ' + token}
  await api('/notifications', history)
  await api('/users', history, undefined, 401)
  const {token:other} = await api('/admin/companies/1/access', root, {})
  const otherCompany = {...root, Authorization:'Bearer ' + other}
  console.log('Sessões e permissões de administração confirmadas.')
  const endpoint = '/company/webhook'
  assert.equal((await api(endpoint, admin)).webhook, null)
  const hook = {
    url: 'https://webhook.example.test/path?key=fixture', enabled: true,
    notifyOpen: true, notifyPending: false, queues: [2, 2, 7], notifyWithoutQueue: true
  }
  await api(endpoint, history, undefined, 401)
  await api(endpoint, admin, { ...hook, url: 'https://127.0.0.1/' }, 400, 'PUT')
  assert.deepEqual((await api(endpoint, maintenance, hook, 200, 'PUT')).webhook.queues, [2, 7])
  assert.equal((await api(endpoint, admin)).webhook.url, hook.url)
  assert.equal((await api(endpoint, otherCompany)).webhook, null)
  const { rows: [config] } = await db.getPool().query('SELECT webhook_config FROM companies WHERE id=$1', [company.id])
  assert.ok(!JSON.stringify(config).includes(hook.url))
  await api(path, root, { name: registration.name, ticketzCompanyId: 22 }, 200, 'PUT')
  assert.equal((await api(endpoint, admin)).webhook.enabled, false)
  console.log('Webhook por empresa, URL cifrada e pausa ao trocar o vínculo Ticketz confirmados.')


  const makeUser = id => api('/users', admin, {name:"João D'Ávila", ticketzUserId:id, isAdmin:false}, 201)
  const a = await makeUser(1)
  const b = await makeUser(2)
  assert.ok(a.local?.password && b.local?.password)
  const local = '/users/' + a.user.id + '/ntfy/local'
  await api(local, otherCompany, {action:'password'}, 409)
  await api(local, admin, {action:'create', topic:'manual'}, 400)
  assert.equal((await api('/users', maintenance)).users.length, 2)
  assert.equal((await api('/users', otherCompany)).users.length, 0)
  const topic = a.local.topic
  const read = async (account, topicName = topic) => {
    const headers = account ? {Authorization:'Basic ' + Buffer.from(account.reader + ':' + account.password).toString('base64')} : {}
    return fetch('http://ntfy/' + topicName + '/json?poll=1', {headers})
  }
  const {rows:[record]} = await db.getPool().query("SELECT local_publisher FROM companies WHERE id=$1", [company.id])
  const writer = ntfy.openPublisherToken(company.id, ntfy.internalNtfy, record.local_publisher)
  const writerRead = await fetch('http://ntfy/' + topic + '/json?poll=1', {
    headers: {Authorization:'Bearer ' + writer}
  })
  assert.ok([401,403].includes(writerRead.status))
  const readerAuth = 'Basic ' + Buffer.from(a.local.reader + ':' + a.local.password).toString('base64')
  for (const headers of [{}, {Authorization:readerAuth}]) {
    const denied = await fetch('http://ntfy/' + topic, {method:'POST', headers, body:'Teste isolado de permissão'})
    assert.ok([401,403].includes(denied.status))
  }
  console.log('Escrita anônima e do leitor bloqueadas. Leitura do publicador bloqueada.')
  const dst = {managed:true, companyId:company.id, topic, sealedToken:record.local_publisher}
  assert.ok(await ntfy.publishNtfy(dst, 'Teste isolado', 'Somente dados fictícios'))
  assert.ok([401,403].includes((await read()).status))
  assert.ok([401,403].includes((await read(b.local)).status))
  const response = await read(a.local)
  assert.equal(response.status, 200)
  const messages = (await response.text()).trim().split('\n').map(line => JSON.parse(line))
  const published = messages.find(message => message.event === 'message')
  assert.equal(published?.message, 'Somente dados fictícios')
  assert.equal(published.priority, 4)
  let poll = null
  for (let attempt = 0; attempt < 30 && !poll; attempt++) {
    poll = await (await fetch('http://upstream:8080/', {signal: AbortSignal.timeout(3000)})).json()
    if (!poll) await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(poll)
  const topicHash = createHash('sha256').update(process.env.URL_NTFY + '/' + topic).digest('hex')
  assert.equal(poll.path, '/' + topicHash)
  assert.equal(poll.body, '')
  assert.equal(poll.headers['x-poll-id'], published.id)
  assert.equal(poll.headers.authorization, undefined)
  assert.equal(poll.headers.cookie, undefined)
  console.log('Prioridade 4, cache autorizado e poll request sem conteúdo ou credencial local confirmados.')
  for (const [setting, priority] of [['3', 3], ['urgent', 5]]) {
    process.env.NTFY_PRIORITY = setting
    const message = 'Teste de prioridade ' + setting
    assert.ok(await ntfy.publishNtfy(dst, 'Teste isolado', message))
    const cached = (await (await read(a.local)).text()).trim().split('\n').map(line => JSON.parse(line))
    assert.equal(cached.find(item => item.message === message)?.priority, priority)
  }
  process.env.NTFY_PRIORITY = '4'
  console.log('Prioridades normal e máxima configuradas pelo ambiente confirmadas.')

  const prefs = '/users/' + a.user.id + '/notification-preferences'
  const filters = {queues:[2], notifyOpen:true, notifyPending:true}
  const getPriority = async user => (await api('/users/' + user.id + '/ntfy', admin)).preferences.ntfyPriority
  assert.equal((await api('/company/ntfy', admin)).defaultPriority, 4)
  assert.equal(await getPriority(a.user), null)
  for (const ntfyPriority of [0, 6, 3.5, '3', false, [3], {}]) {
    await api(prefs, admin, {...filters, ntfyPriority}, 400, 'PUT')
  }
  await api(prefs, otherCompany, {...filters, ntfyPriority:5}, 404, 'PUT')
  await api(prefs, maintenance, {...filters, ntfyPriority:3}, 200, 'PUT')
  assert.equal((await api(prefs, admin, filters, 200, 'PUT')).ntfyPriority, 3)
  assert.equal(await getPriority(a.user), 3)
  assert.equal(await getPriority(b.user), null)

  assert.ok(await ticketz.configureTicketz(company.id, 22, {email:'test@example.test', password:randomUUID()}))
  socket.emit('ready')
  const [onMessage] = socket.listeners('company-22-appMessage')
  const send = async status => {
    const ticket = {id:123, uuid:randomUUID(), companyId:22, status, queueId:2, userId:status === 'open' ? 1 : null}
    const message = {id:randomUUID(), ticketId:ticket.id, body:randomUUID()}
    await onMessage({action:'create', ticket, message})
    return message.body
  }
  const deliveredPriority = async (account, body) => {
    const cached = (await (await read(account, account.topic)).text()).trim().split('\n').map(line => JSON.parse(line))
    return cached.find(item => item.message?.includes(body))?.priority
  }
  const pendingBody = await send('pending')
  assert.equal(await deliveredPriority(a.local, pendingBody), 3)
  assert.equal(await deliveredPriority(b.local, pendingBody), 4)
  process.env.NTFY_PRIORITY = 'low'
  assert.equal((await api('/company/ntfy', admin)).defaultPriority, 2)
  assert.equal(await deliveredPriority(a.local, await send('open')), 3)
  await api(prefs, admin, {...filters, ntfyPriority:null}, 200, 'PUT')
  assert.equal(await getPriority(a.user), null)
  assert.equal(await deliveredPriority(a.local, await send('open')), 2)
  ticketz.disconnectCompanyTicketz(22)
  console.log('Prioridade por destinatário, isolamento, compatibilidade e restauração do padrão confirmados.')
  const rotated = await api(local, admin, {action:'rotate', previous:topic})
  assert.notEqual(rotated.topic, topic)
  assert.ok([401,403].includes((await read(a.local)).status))
  const changed = await api(local, admin, {action:'password'})
  assert.equal((await read(changed, rotated.topic)).status, 200)
  assert.ok([401,403].includes((await read(a.local, rotated.topic)).status))
  await api('/users/' + a.user.id, admin, undefined, 200, 'DELETE')
  assert.ok([401,403].includes((await read(changed, rotated.topic)).status))
  console.log('Publicação, leitura individual, bloqueio anônimo, rotação e revogação confirmados.')
  const {admins} = await api(path + '/admins', root)
  await api(path + '/admins/' + admins[0].id + '/password', root, {password:randomUUID()}, 200, 'PUT')
  await api('/users', admin, undefined, 401)
  await api(path, root, undefined, 200, 'DELETE')
  await api('/users', admin, undefined, 401)
  await api('/auth/logout', root, {}, 204)
  await api('/auth/me', root, undefined, 401)
  await api('/admin/companies', root, undefined, 401)
  await api('/users', maintenance, undefined, 401)
  console.log('Exclusão de empresa e logout confirmados.')
  server.close()
  await db.getPool().end()
}
main().catch(err => {
  // Não registrar respostas, cabeçalhos ou credenciais de teste.
  console.error('Falha no teste isolado', err.code, err.stack?.split('\n').find(line => line.includes('[stdin]')))
  process.exit(1)
})
