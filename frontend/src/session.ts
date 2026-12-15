// O JWT fica no cookie HttpOnly. Este identificador só funciona com o cookie da mesma sessão.
export function sessionHeaders() {
  return { 'X-Netpush-Session': sessionStorage.getItem('netpush_panel_session') ?? '' }
}

export function endSession() {
  const headers = sessionHeaders()
  sessionStorage.removeItem('netpush_panel_session')
  sessionStorage.removeItem('netpush_panel_role')
  return fetch('/api/auth/logout', { method: 'POST', headers, keepalive: true }).catch(() => undefined)
}
