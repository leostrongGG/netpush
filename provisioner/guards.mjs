import { timingSafeEqual, createHash } from 'node:crypto'

export function authorized(header, key) {
  if (typeof header !== 'string' || !key) return false
  const digest = value => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(header), digest('Bearer ' + key))
}

// O CLI interpreta opções e curingas. Aceitar só o formato dos tópicos locais.
export function validTopic(value) {
  return typeof value === 'string' && value.length <= 64 &&
    /^[a-z0-9_]{1,16}-[a-z0-9]+(?:-[a-z0-9]+)+-[a-z0-9]{12}$/.test(value)
}

export function validId(id) {
  return Number.isSafeInteger(id) && id > 0 && id <= 2147483647
}
