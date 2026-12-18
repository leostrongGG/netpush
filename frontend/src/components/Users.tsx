import PanelHeader from './PanelHeader'
import { sessionHeaders, endSession } from '../session'
import React, { useEffect, useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import ManagedAccount, { type LocalAccount } from './ManagedAccount'

type Server = {
  defaultPriority: number
  serverUrl: string | null
  hasToken: boolean
  localUrl: string | null
  managed: boolean
  publisherReady: boolean
}
type User = { id: number; name: string | null }
type Preferences = {
  ntfyPriority: number | null
  queues: number[]
  notifyPending: boolean
  notifyOpen: boolean
  isAdmin: boolean
  notifyWithoutQueue: boolean
}
type Settings = {
  topic: string
  local: LocalAccount
  custom: boolean
  preferences: Preferences
}

const priorityNames = ['Mínima', 'Baixa', 'Normal', 'Alta', 'Máxima']

export default function Users({ maintenance, onReturn }: {
  maintenance?: { token: string; name: string }
  onReturn?: () => void
}) {
  const navigate = useNavigate()
  const globalPanel = !maintenance && sessionStorage.getItem('netpush_panel_role') === 'superadmin'
  const token = maintenance?.token ?? sessionStorage.getItem('netpush_panel_session')
  const [users, setUsers] = useState<User[] | null>(null)
  const [recipientName, setRecipientName] = useState('')
  const [ticketzUserId, setTicketzUserId] = useState('')
  const [ticketzAdmin, setTicketzAdmin] = useState(false)
  const [userId, setUserId] = useState('')
  const [settings, setSettings] = useState<Settings | null>(null)
  const [serverUrl, setServerUrl] = useState('')
  const [savedServerUrl, setSavedServerUrl] = useState<string | null>(null)
  const [managed, setManaged] = useState(false)
  const [localUrl, setLocalUrl] = useState<string | null>(null)
  const [publisherReady, setPublisherReady] = useState(false)
  const [hasToken, setHasToken] = useState(false)
  const [publisherToken, setPublisherToken] = useState('')
  const [allowAnonymous, setAllowAnonymous] = useState(false)
  const [topic, setTopic] = useState('')
  const [queueIds, setQueueIds] = useState('')
  const [defaultPriority, setDefaultPriority] = useState<number | null>(null)
  const [ntfyPriority, setNtfyPriority] = useState<number | null>(null)
  const [notifyPending, setNotifyPending] = useState(true)
  const [notifyOpen, setNotifyOpen] = useState(true)
  const [recipientIsAdmin, setRecipientIsAdmin] = useState(false)
  const [notifyWithoutQueue, setNotifyWithoutQueue] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  async function request<T>(path: string, body?: object, method = body ? 'PUT' : 'GET'): Promise<T> {
    const response = await fetch('/api' + path, {
      method,
      headers: {
        ...sessionHeaders(),
        ...(maintenance && { Authorization: 'Bearer ' + maintenance.token }),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store'
    })
    if (response.status === 401) {
      if (maintenance) onReturn?.()
      else if (sessionStorage.getItem('netpush_panel_session') === token) signOut()
      throw new Error('Sessão expirada.')
    }
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || 'Falha ao consultar o Netpush.')
    return data
  }

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    setSuccess('')
    try { await action() }
    catch (err) { setError(err instanceof Error ? err.message : 'Falha de conexão.') }
    finally { setBusy(false) }
  }

  function showSettings(data: Settings) {
    setSettings(data)
    setTopic(data.topic)
  }

  function loadUser(id: string) {
    setUserId(id)
    setSettings(null)
    if (id) void run(async () => {
      const data = await request<Settings>('/users/' + id + '/ntfy')
      showSettings(data)
      showPreferences(data.preferences)
    })
  }

  function showPreferences(data: Preferences) {
    setNtfyPriority(data.ntfyPriority ?? null)
    setQueueIds(data.queues.join(', '))
    setNotifyPending(data.notifyPending)
    setNotifyOpen(data.notifyOpen)
    setRecipientIsAdmin(data.isAdmin)
    setNotifyWithoutQueue(data.notifyWithoutQueue)
  }

  function savePreferences() {
    void run(async () => {
      const ids = queueIds.trim() ? queueIds.split(',').map(id => id.trim()) : []
      if (ids.some(id => !/^\d+$/.test(id) || Number(id) < 1 || Number(id) > 2147483647)) {
        throw new Error('Informe IDs de filas separados por vírgulas.')
      }
      const data = await request<Preferences>('/users/' + userId + '/notification-preferences', {
        queues: ids.map(Number), notifyPending, notifyOpen, ntfyPriority,
        isAdmin: recipientIsAdmin, notifyWithoutQueue: recipientIsAdmin && notifyWithoutQueue
      })
      showPreferences(data)
      setSuccess('Preferências de notificação salvas.')
    })
  }

  function saveTopic(reset = false) {
    void run(async () => {
      const data = await request<Settings>('/users/' + userId + '/ntfy', {
        topic: reset ? null : topic.trim()
      })
      showSettings({ ...data, local: { ...data.local, password: settings?.local.password } })
      setSuccess(reset ? 'Tópico automático restaurado.' : 'Tópico salvo.')
    })
  }

  function switchServer(enable: boolean) {
    if (enable !== managed && !window.confirm(enable
      ? 'Ativar o servidor local para toda a empresa? Confirme que os celulares já assinam os novos tópicos.'
      : 'Usar o servidor externo da empresa? O envio dependerá da URL e dos tópicos externos configurados.')) return
    void run(async () => {
      await request('/company/ntfy/mode', { managed: enable })
      setSettings(null)
      setUserId('')
      setAllowAnonymous(false)
      setPublisherToken('')
      await loadCompany()
      setSuccess(enable ? 'Servidor local ativado.' : 'Modo externo selecionado.')
    })
  }

  function updateAccount(action: 'create' | 'password' | 'rotate') {
    if (!settings) return
    void run(async () => {
      const local = await request<LocalAccount>('/users/' + userId + '/ntfy/local', {
        action, previous: settings.local.topic
      }, 'POST')
      setPublisherReady(true)
      setSettings({ ...settings, local: { ...local, password: local.password ?? settings.local.password } })
      setSuccess(action === 'rotate' ? 'Assine o novo tópico no celular.' : 'Acesso ao ntfy atualizado.')
    })
  }

  function deleteRecipient(id: string) {
    const user = users?.find(candidate => String(candidate.id) === id)
    if (!user || !window.confirm(`Excluir ${user.name || 'este usuário'} e seu acesso ao ntfy gerenciado pelo Netpush?`)) return
    void run(async () => {
      await request('/users/' + id, undefined, 'DELETE')
      setUsers(current => current?.filter(candidate => String(candidate.id) !== id) ?? [])
      setUserId('')
      setSettings(null)
      setSuccess('Usuário excluído.')
    })
  }

  function signOut() {
    void endSession()
    navigate('/login', { replace: true })
  }

  async function loadCompany() {
    const [company, result] = await Promise.all([
      request<Server>('/company/ntfy'),
      request<{ users: User[] }>('/users')
    ])
    setServerUrl(company.serverUrl ?? '')
    setDefaultPriority(company.defaultPriority)
    setSavedServerUrl(company.serverUrl)
    setHasToken(company.hasToken)
    setManaged(company.managed)
    setLocalUrl(company.localUrl)
    setPublisherReady(company.publisherReady)
    setUsers(result.users)
  }

  useEffect(() => {
    if (!token) {
      navigate('/login', { replace: true })
      return
    }
    if (!globalPanel) void run(loadCompany)
  }, [token, navigate, globalPanel])

  if (!token) return null;

  if (globalPanel) return <Navigate to="/admin" replace />

  return (
    <div className="min-h-screen bg-gray-50">
      <PanelHeader maintenanceName={maintenance?.name} onReturn={onReturn} />

      {/* Main Content */}
      <main className="container py-8">
        {/* Page Header */}
        <div className="mb-8">
          <h1 className="page-title">Notificações ntfy</h1>
          <p className="page-subtitle">Configure o servidor, usuários e preferências de notificação</p>
          <Link className="btn btn-secondary mt-3" to={maintenance ? '/admin/webhook' : '/webhook'}>
            Configurar webhook
          </Link>
        </div>

        {/* Notifications */}
        {(error || success) && (
          <div className={`alert ${error ? 'alert-error' : 'alert-success'} mb-6`} role={error ? 'alert' : 'status'}>
            <svg className="alert-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              {error ? (
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
              ) : (
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              )}
            </svg>
            <div className="alert-content">
              <p className="alert-message">{error || success}</p>
            </div>
            <button type="button" className="alert-close" onClick={() => { setError(''); setSuccess('') }} aria-label="Fechar">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
        )}

        {users === null ? (
          <div className="card">
            <div className="card-body flex items-center justify-center py-12">
              {busy ? (
                <div className="flex flex-col items-center gap-4">
                  <div className="spinner-lg" aria-hidden="true"></div>
                  <p className="text-gray-500">Carregando configurações…</p>
                </div>
              ) : (
                <button type="button" onClick={() => void run(loadCompany)} className="btn btn-primary">
                  Tentar novamente
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* Server Configuration Section */}
            <div className="card mb-6">
              <div className="card-header">
                <h2 className="card-title">Servidor de Notificações</h2>
              </div>
              <div className="card-body">
                {localUrl && (
                  <div className="space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 p-4 bg-gray-50 rounded-lg">
                      <div>
                        <p className="font-medium text-gray-900">
                          <span className={managed ? 'badge badge-success mr-2' : 'badge badge-info mr-2'}>
                            {managed ? 'Gerenciado pelo Netpush' : 'Externo'}
                          </span>
                          {managed ? localUrl : savedServerUrl || 'Configure a URL abaixo'}
                        </p>
                      </div>
                      <div className="flex gap-2">
                        {managed && !publisherReady && (
                          <button
                            type="button"
                            className="btn btn-warning btn-sm"
                            disabled={busy}
                            onClick={() => switchServer(true)}
                          >
                            Tentar ativar novamente
                          </button>
                        )}
                        <button
                          type="button"
                          className={managed ? 'btn btn-secondary btn-sm' : 'btn btn-primary btn-sm'}
                          disabled={busy}
                          onClick={() => switchServer(!managed)}
                        >
                          {managed ? 'Usar servidor externo' : 'Ativar ntfy local'}
                        </button>
                      </div>
                    </div>

                    {managed && !publisherReady && (
                      <div className="alert alert-warning">
                        <svg className="alert-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                        </svg>
                        <div className="alert-content">
                          <p className="alert-message">Ativação da conta de envio pendente.</p>
                        </div>
                      </div>
                    )}

                    {!managed && (
                      <p className="text-sm text-gray-600">
                        Para migrar para <strong>{localUrl}</strong>, prepare o acesso de cada usuário abaixo e atualize as assinaturas nos celulares.
                      </p>
                    )}
                  </div>
                )}

                {!managed && (
                  <form onSubmit={event => {
                    event.preventDefault()
                    void run(async () => {
                      const company = await request<Server>('/company/ntfy', {
                        serverUrl, publisherToken: publisherToken.trim() || undefined, allowAnonymous
                      })
                      setServerUrl(company.serverUrl ?? '')
                      setSavedServerUrl(company.serverUrl)
                      setPublisherToken('')
                      setHasToken(company.hasToken)
                      setAllowAnonymous(false)
                      setSuccess(company.hasToken ? 'Credencial salva. Confira as permissões de cada tópico no ntfy.' : 'Servidor salvo sem credencial.')
                    })
                  }}>
                    {savedServerUrl && (
                      <div className={`alert ${hasToken ? 'alert-success' : 'alert-warning'} mb-4`}>
                        <svg className="alert-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                          {hasToken ? (
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                          ) : (
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                          )}
                        </svg>
                        <div className="alert-content">
                          <p className="alert-message">
                            {hasToken ? 'Token de publicação cadastrado.' : 'Envio sem credencial. Quem conhece o tópico pode ter acesso às prévias.'}
                          </p>
                        </div>
                      </div>
                    )}

                    <div className="space-y-4">
                      <div className="form-group">
                        <label htmlFor="server-url" className="form-label required">URL do ntfy</label>
                        <input
                          id="server-url"
                          type="url"
                          required
                          placeholder="https://ntfy.suaempresa.com.br"
                          disabled={busy}
                          value={serverUrl}
                          onChange={event => {
                            setServerUrl(event.target.value)
                            setPublisherToken('')
                            setAllowAnonymous(false)
                          }}
                          className="form-input"
                        />
                      </div>

                      <div className="form-group">
                        <label htmlFor="publisher-token" className="form-label">
                          Token de publicação do ntfy
                        </label>
                        <input
                          id="publisher-token"
                          type="password"
                          autoComplete="new-password"
                          value={publisherToken}
                          placeholder={hasToken && savedServerUrl === serverUrl ? 'Deixe em branco para manter o token' : 'tk_…'}
                          disabled={busy || allowAnonymous}
                          required={!allowAnonymous && (!hasToken || savedServerUrl !== serverUrl)}
                          onChange={event => setPublisherToken(event.target.value)}
                          className="form-input"
                        />
                        <p className="form-help">Use uma conta com permissão de escrita. Com o token, o envio de prévias exige que o ntfy recuse leitura anônima.</p>
                      </div>

                      <label className="form-checkbox">
                        <input
                          type="checkbox"
                          checked={allowAnonymous}
                          disabled={busy}
                          onChange={event => { setAllowAnonymous(event.target.checked); setPublisherToken('') }}
                        />
                        <span>Aceito enviar prévias sem credencial e remover o token salvo</span>
                      </label>

                      <button type="submit" className="btn btn-primary" disabled={busy}>
                        Salvar servidor da empresa
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>

            {/* Add User Form */}
            <div className="card mb-6">
              <div className="card-header">
                <h2 className="card-title">Cadastrar Usuário</h2>
              </div>
              <div className="card-body">
                <form onSubmit={event => {
                  event.preventDefault()
                  void run(async () => {
                    const { user, local } = await request<{ user: User; local?: LocalAccount | null }>('/users', {
                      name: recipientName, ticketzUserId: Number(ticketzUserId), isAdmin: ticketzAdmin
                    }, 'POST')
                    setUsers(previous => [...(previous ?? []), user])
                    setRecipientName('')
                    setTicketzUserId('')
                    setTicketzAdmin(false)
                    if (managed) {
                      setUserId(String(user.id))
                      const preferences = {
                        queues: [], notifyPending: true, notifyOpen: true, ntfyPriority: null,
                        isAdmin: ticketzAdmin, notifyWithoutQueue: false
                      }
                      showPreferences(preferences)
                      showSettings({ topic: local?.topic || '', custom: false, preferences,
                        local: local || { topic: null, reader: null, pending: true } })
                      if (local) setPublisherReady(true)
                    }
                    setSuccess('Usuário cadastrado.')
                  })
                }}>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="form-group">
                      <label htmlFor="recipient-name" className="form-label required">Nome</label>
                      <input
                        id="recipient-name"
                        type="text"
                        required
                        maxLength={150}
                        value={recipientName}
                        disabled={busy}
                        onChange={event => setRecipientName(event.target.value)}
                        className="form-input"
                        placeholder="João Silva"
                      />
                    </div>
                    <div className="form-group">
                      <label htmlFor="ticketz-user-id" className="form-label required">ID do usuário no Ticketz</label>
                      <input
                        id="ticketz-user-id"
                        type="number"
                        required
                        min={1}
                        max={2147483647}
                        value={ticketzUserId}
                        disabled={busy}
                        onChange={event => setTicketzUserId(event.target.value)}
                        className="form-input"
                        placeholder="1"
                      />
                    </div>
                    <div className="form-group flex items-end">
                      <label className="form-checkbox w-full">
                        <input
                          type="checkbox"
                          checked={ticketzAdmin}
                          disabled={busy}
                          onChange={event => setTicketzAdmin(event.target.checked)}
                        />
                        <span>Administrador no Ticketz</span>
                      </label>
                    </div>
                  </div>
                  <button type="submit" className="btn btn-primary mt-4" disabled={busy}>
                    Cadastrar usuário
                  </button>
                </form>
              </div>
            </div>

            {/* User Selector */}
            <div className="card mb-6">
              <div className="card-body">
                {users.length ? (
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <label htmlFor="user-select" className="form-label mb-0">Usuário</label>
                    <select
                      id="user-select"
                      value={userId}
                      disabled={busy}
                      onChange={event => loadUser(event.target.value)}
                      className="form-input w-full sm:w-64"
                    >
                      <option value="">Selecione um usuário</option>
                      {users.map(user => (
                        <option key={user.id} value={user.id}>
                          {user.name || 'Usuário'} · #{user.id}
                        </option>
                      ))}
                    </select>
                    {userId && (
                      <button
                        type="button"
                        className="btn btn-danger"
                        disabled={busy}
                        onClick={() => deleteRecipient(userId)}
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                        Excluir usuário
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="empty-state py-8">
                    <svg className="empty-state-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z" />
                    </svg>
                    <h3 className="empty-state-title">Nenhum usuário cadastrado</h3>
                    <p className="empty-state-message">Cadastre o primeiro usuário usando o formulário acima.</p>
                  </div>
                )}
              </div>
            </div>

            {/* User Settings */}
            {settings && (
              <div className="space-y-6">
                {/* Managed Account Section */}
                {localUrl && (
                  <ManagedAccount
                    key={userId}
                    server={localUrl}
                    active={managed}
                    busy={busy}
                    account={settings.local}
                    onChange={updateAccount}
                    onDismiss={() => setSettings({ ...settings, local: { ...settings.local, password: undefined } })}
                  />
                )}

                {/* External Server Topic */}
                {!managed && (
                  <div className="card">
                    <div className="card-header">
                      <h2 className="card-title">Tópico do Servidor Externo</h2>
                    </div>
                    <div className="card-body">
                      <form onSubmit={event => { event.preventDefault(); saveTopic() }}>
                        <div className="form-group">
                          <label htmlFor="topic" className="form-label required">Tópico</label>
                          <input
                            id="topic"
                            type="text"
                            required
                            pattern="[a-zA-Z0-9_\-]{1,64}"
                            maxLength={64}
                            value={topic}
                            disabled={busy}
                            onChange={event => setTopic(event.target.value)}
                            className="form-input"
                          />
                        </div>
                        <div className="btn-group flex-wrap">
                          <button type="submit" className="btn btn-primary" disabled={busy}>
                            Salvar tópico
                          </button>
                          {settings.custom && (
                            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => saveTopic(true)}>
                              Restaurar tópico automático
                            </button>
                          )}
                        </div>
                        {savedServerUrl && (
                          <div className="mt-4 p-4 bg-gray-50 rounded-lg">
                            <p className="text-sm text-gray-600">
                              No app ntfy, adicione <strong>{savedServerUrl}</strong> com a conta de leitura deste usuário. Assine <strong>{settings.topic}</strong>.
                            </p>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm mt-2"
                              disabled={busy || topic !== settings.topic || serverUrl !== savedServerUrl}
                              onClick={() => void run(async () => {
                                const { access } = await request<{ access: string }>('/users/' + userId + '/ntfy/access')
                                if (access === 'open') throw new Error('O servidor aceita leitura anônima. Restrinja o tópico no ntfy.')
                                if (access !== 'blocked') throw new Error('Não foi possível confirmar o bloqueio da leitura anônima.')
                                setSuccess('O servidor recusou a leitura anônima deste tópico. Confira também as permissões de escrita no ntfy.')
                              })}
                            >
                              Verificar leitura anônima
                            </button>
                          </div>
                        )}
                      </form>
                    </div>
                  </div>
                )}

                {/* Notification Preferences */}
                <div className="card">
                  <div className="card-header">
                    <h2 className="card-title">Preferências de notificação</h2>
                  </div>
                  <div className="card-body">
                    <form onSubmit={event => { event.preventDefault(); savePreferences() }}>
                      {defaultPriority != null && (
                        <div className="form-group">
                          <label htmlFor="ntfy-priority" className="form-label">Prioridade do tópico</label>
                          <select
                            id="ntfy-priority"
                            className="form-input"
                            aria-describedby="ntfy-priority-help"
                            value={ntfyPriority ?? ''}
                            disabled={busy}
                            onChange={event => setNtfyPriority(event.target.value ? Number(event.target.value) : null)}
                          >
                            <option value="">Padrão da instalação ({defaultPriority} · {priorityNames[defaultPriority - 1]})</option>
                            {priorityNames.map((name, index) => (
                              <option key={name} value={index + 1}>{index + 1} · {name}</option>
                            ))}
                          </select>
                          <p id="ntfy-priority-help" className="form-help" aria-live="polite">
                            {(ntfyPriority ?? defaultPriority) === 5
                              ? 'A prioridade máxima pode disparar alertas críticos no iPhone, mesmo no modo silencioso.'
                              : 'A escolha vale para as próximas notificações deste usuário. O som também depende do celular.'}
                          </p>
                        </div>
                      )}
                      <div className="form-group">
                        <label htmlFor="queue-ids" className="form-label">IDs das filas</label>
                        <input
                          id="queue-ids"
                          type="text"
                          value={queueIds}
                          placeholder="Ex.: 2, 5"
                          disabled={busy}
                          onChange={event => setQueueIds(event.target.value)}
                          className="form-input"
                        />
                        <p className="form-help">Deixe vazio para incluir todas as filas.</p>
                      </div>

                      <div className="space-y-3">
                        <label className="form-checkbox">
                          <input
                            type="checkbox"
                            checked={recipientIsAdmin}
                            disabled={busy}
                            onChange={event => {
                              setRecipientIsAdmin(event.target.checked)
                              if (!event.target.checked) setNotifyWithoutQueue(false)
                            }}
                          />
                          <span>Administrador no Ticketz</span>
                        </label>

                        {recipientIsAdmin && (
                          <label className="form-checkbox ml-6">
                            <input
                              type="checkbox"
                              checked={notifyWithoutQueue}
                              disabled={busy}
                              onChange={event => setNotifyWithoutQueue(event.target.checked)}
                            />
                            <span>Receber mensagens de tickets sem fila</span>
                          </label>
                        )}

                        <label className="form-checkbox">
                          <input
                            type="checkbox"
                            checked={notifyPending}
                            disabled={busy}
                            onChange={event => setNotifyPending(event.target.checked)}
                          />
                          <span>Aguardando (pending)</span>
                        </label>

                        <label className="form-checkbox">
                          <input
                            type="checkbox"
                            checked={notifyOpen}
                            disabled={busy}
                            onChange={event => setNotifyOpen(event.target.checked)}
                          />
                          <span>Em atendimento (open)</span>
                        </label>
                      </div>

                      <button type="submit" className="btn btn-primary mt-4" disabled={busy}>
                        Salvar preferências
                      </button>
                    </form>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  )
}
