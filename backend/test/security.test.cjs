const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')

Object.assign(process.env, {
  NTFY_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
  TICKETZ_URL: 'http://backend:3000', TICKETZ_EMAIL: 'teste@example.test'
})
const db = require('../dist/db')
const guards = require('../dist/guards')
const ntfy = require('../dist/ntfy')

test('cookie de renovação é autenticado e vinculado à conexão', () => {
  const cookie = 'jrt=' + crypto.randomUUID()
  const key = 'ticketz_jrt:17:teste'
  const value = db.sealSession(key, cookie)
  assert.ok(!value.includes(cookie))
  assert.notEqual(value, db.sealSession(key, cookie))
  assert.equal(db.openSession(key, value), cookie)
  assert.throws(() => db.openSession('ticketz_jrt', value))
  assert.throws(() => db.openSession(key, value.slice(0, -8)))
  assert.equal(db.openSession(key, cookie), null)
  assert.throws(() => db.sealSession(key, cookie + '\n'))
})

test('token do ntfy fica vinculado ao servidor e à empresa', () => {
  const url = 'https://ntfy.example.test'
  const sealed = ntfy.sealPublisherToken(2, url, 'fixture')
  assert.equal(ntfy.openPublisherToken(2, url, sealed), 'fixture')
  assert.throws(() => ntfy.openPublisherToken(1, url, sealed))
  assert.throws(() => ntfy.openPublisherToken(2, ntfy.internalNtfy, sealed))
})

test('origens, IDs e tópicos têm formatos restritos', () => {
  assert.equal(guards.parseId('14'), 14)
  for (const value of ['1/2', 0, null, [], ' 2', 2147483648, 3.5]) assert.equal(guards.parseId(value), null)
  for (const url of ['http://private.test', 'https://127.0.0.1', 'https://host.test/path',
    'https://user@host.test', 'https://a.test?a=b', 'https://localhost', 'https://[::1]']) {
    assert.equal(ntfy.configuredNtfyServer(url), null)
  }
  assert.equal(ntfy.configuredNtfyServer('https://notify.test:8443/'), 'https://notify.test:8443')
  assert.throws(() => guards.ticketzOrigin('http://public.example.test'))
  assert.throws(() => guards.ticketzOrigin('http://backend:3000', true))
  assert.equal(guards.ticketzOrigin('http://backend:3000'), 'http://backend:3000')
  assert.equal(ntfy.validTopic(null), false)
  assert.equal(ntfy.validTopic('one,two'), false)
  assert.equal(guards.logField('name\nline'), 'name_line')
})

test('webhook valida destino, isola a URL por empresa e aplica filtros de administrador', async () => {
  const axios = require('axios')
  const originalAdapter = axios.defaults.adapter
  const requests = []
  axios.defaults.adapter = async config => {
    requests.push(config)
    return { status: 204, statusText: 'No Content', headers: {}, config }
  }
  let webhook
  try {
    webhook = require('../dist/webhook')
  } finally {
    axios.defaults.adapter = originalAdapter
  }
  const { webhookSettings, sealWebhook, openWebhook, matchesWebhook, publishWebhook } = webhook
  const input = {
    url: 'https://receiver.example.test/incoming?key=example', enabled: true,
    notifyPending: true, notifyOpen: false, queues: [2, 2, 7], notifyWithoutQueue: false
  }
  const settings = webhookSettings(input)
  assert.deepEqual(settings.queues, [2, 7])
  const stored = sealWebhook(1, settings)
  assert.ok(!JSON.stringify(stored).includes(input.url))
  assert.deepEqual(openWebhook(1, stored), settings)
  assert.throws(() => openWebhook(2, stored))
  assert.ok(matchesWebhook(stored, 'pending', 2))
  assert.ok(!matchesWebhook(stored, 'pending', 3))
  assert.ok(!matchesWebhook(stored, 'pending', null))
  assert.ok(!matchesWebhook(stored, 'open', 2))
  assert.ok(!matchesWebhook(stored, 'closed', 2))
  const anyQueue = { ...stored, queues: [], notifyOpen: true }
  assert.ok(matchesWebhook(anyQueue, 'open', 98))
  assert.ok(!matchesWebhook(anyQueue, 'open', null))
  assert.ok(matchesWebhook({ ...anyQueue, notifyWithoutQueue: true }, 'open', null))
  assert.ok(!matchesWebhook({ ...anyQueue, enabled: false }, 'open', 98))
  for (const url of ['http://receiver.example.test', 'https://127.0.0.1/webhook', 'https://user@receiver.example.test', 'https://receiver.example.test/#frag']) {
    assert.equal(webhookSettings({ ...input, url }), null)
  }
  assert.equal(webhookSettings({ ...input, notifyPending: false }), null)

  const notification = { event: 'ticket.message.created', ticketId: 9 }
  await publishWebhook(1, stored, notification)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].method, 'post')
  assert.equal(requests[0].url, settings.url)
  assert.deepEqual(JSON.parse(requests[0].data), notification)
  assert.equal(requests[0].proxy, false)
  assert.equal(requests[0].maxRedirects, 0)
})

test('webhook envia texto completo e representa mídias por link HTTPS', () => {
  const { webhookMessage } = require('../dist/webhook')
  const origin = 'https://tickets.example.test'
  const text = 'Mensagem recebida com acentos e quebras\n'.repeat(500)
  assert.deepEqual(webhookMessage({ body: text }, origin), { type: 'text', content: text, mediaUrl: null })
  assert.deepEqual(webhookMessage({
    body: 'Legenda da imagem', mediaType: 'image',
    mediaUrl: 'https://storage.example.test/photo.jpg?signature=fixture'
  }, origin), {
    type: 'image', content: 'Legenda da imagem',
    mediaUrl: 'https://storage.example.test/photo.jpg?signature=fixture'
  })
  assert.equal(webhookMessage({ mediaUrl: 'public/attachment.pdf' }, origin).mediaUrl,
    'https://tickets.example.test/backend/public/attachment.pdf')
  assert.equal(webhookMessage({ mediaUrl: '/backend/public/attachment.pdf' }, origin).mediaUrl,
    'https://tickets.example.test/backend/public/attachment.pdf')
  for (const mediaUrl of ['http://storage.example.test/file', 'data:image/jpeg;base64,AA==', 'blob:https://tickets.example.test/id',
    'https://user@storage.example.test/file']) {
    assert.equal(webhookMessage({ mediaUrl }, origin).mediaUrl, null)
  }
  assert.equal(webhookMessage({ body: 'data:image/jpeg;base64,AA==' }, origin).content, '')
  assert.equal(webhookMessage({ body: 'AB'.repeat(100), mediaType: 'image' }, origin).content, '')
  assert.equal(webhookMessage({ body: '{"ticketzvCard":{"name":"Contato de teste"}}' }, origin).content, '')
})

test('payload de integração inclui vínculos Ticketz e seleciona os campos dos objetos relacionados', () => {
  const { webhookPayload } = require('../dist/webhook')
  const input = {
    companyId: 3, ticketUuid: 'fixture-uuid', ticketUrl: 'https://ticketz.example.test/tickets/fixture',
    frontendOrigin: 'https://ticketz.example.test', preview: 'Olá',
    ticket: {
      id: 7251, status: 'open', queueId: 8, userId: 7, contactId: 22, whatsappId: 12,
      channel: 'whatsapp', createdAt: '2026-01-02T03:04:05Z',
      whatsapp: { id: 12, companyId: 3, name: 'Comercial', session: 'fixture-session' },
      queue: { id: 8, name: 'Vendas' }, user: { id: 7, name: 'Atendente', password: 'fixture-password' }
    },
    message: { id: 'A87BCD', body: 'Olá, gostaria de um orçamento', fromMe: false, quotedMsgId: 'XYZ' },
    contact: { id: 22, companyId: 3, name: 'Cliente de teste', number: '5500000000000', email: 'teste@example.test' }
  }
  const payload = webhookPayload(input)
  assert.deepEqual(
    [payload.companyId, payload.ticketId, payload.queueId, payload.userId, payload.contactId, payload.whatsappId, payload.messageId],
    [3, 7251, 8, 7, 22, 12, 'A87BCD']
  )
  assert.equal(payload.content, input.message.body)
  assert.deepEqual(payload.metadata.whatsapp, { id: 12, name: 'Comercial', channel: 'whatsapp' })
  assert.deepEqual(payload.metadata.queue, { id: 8, name: 'Vendas' })
  assert.deepEqual(payload.metadata.user, { id: 7, name: 'Atendente' })
  assert.equal(payload.metadata.from.number, '5500000000000')
  assert.equal(payload.metadata.ticket.createdAt, '2026-01-02T03:04:05.000Z')
  assert.equal(payload.metadata.message.quotedMessageId, 'XYZ')
  assert.ok(!JSON.stringify(payload).includes('fixture-session'))
  assert.ok(!JSON.stringify(payload).includes('fixture-password'))

  const pending = webhookPayload({
    ...input, contact: { ...input.contact, companyId: 99 },
    ticket: { ...input.ticket, status: 'pending', queueId: null, userId: null, whatsapp: undefined }
  })
  assert.equal(pending.metadata.queue, null)
  assert.equal(pending.metadata.user, null)
  assert.equal(pending.metadata.from.number, null)
  assert.equal(pending.metadata.whatsapp.id, 12)
  assert.equal(pending.metadata.whatsapp.name, null)
})
