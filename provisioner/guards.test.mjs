import test from 'node:test'
import assert from 'node:assert/strict'
import { authorized, validId, validTopic } from './guards.mjs'

test('argumentos de ACL seguem o formato gerado pelo Netpush', () => {
  assert.ok(validTopic('netsapp-nome-da-empresa-joao-dos-santos-q7d4h9w2k5nt'))
  assert.ok(validTopic('app_2-empresa-usuario-abcdefghijkl'))
  for (const topic of ['--help', '-prefix-empresa-nome-q7d4h9w2k5nt', 'prefix-*', 'a/b', 'a,b',
    'app-empresa-usuario-q7d4h9w2k5nt\n', ' ', 'a'.repeat(65), null, ['um']]) assert.equal(validTopic(topic), false)
  for (const value of [-2, 0, 4.5, 2147483648, '2', null, {}]) assert.equal(validId(value), false)
  assert.ok(validId(2147483647))
})

test('chave do provisionador é obrigatória', () => {
  assert.ok(authorized('Bearer teste', 'teste'))
  assert.ok(!authorized('Bearer outro', 'teste'))
  assert.ok(!authorized(undefined, 'teste'))
})
