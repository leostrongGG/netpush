import PanelHeader from './PanelHeader'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { endSession, sessionHeaders } from '../session'

type Filters = {
  url: string
  enabled: boolean
  notifyOpen: boolean
  notifyPending: boolean
  notifyWithoutQueue: boolean
}

type Settings = Filters & { queues: number[] }
type Response = { webhook: Settings | null }
type Maintenance = { token: string; name: string }

const defaults: Filters = {
  url: '', enabled: false, notifyOpen: true, notifyPending: true, notifyWithoutQueue: false
}

export default function Webhook({ maintenance, onSessionExpired }: {
  maintenance?: Maintenance
  onSessionExpired?: () => void
}) {
  const session = sessionHeaders()['X-Netpush-Session']
  const superadmin = sessionStorage.getItem('netpush_panel_role') === 'superadmin'

  if (!session) return <Navigate to="/login" replace />
  if (superadmin && !maintenance) return <Navigate to="/admin" replace />

  return <WebhookForm maintenance={maintenance} onSessionExpired={onSessionExpired} />
}

function WebhookForm({ maintenance, onSessionExpired }: {
  maintenance?: Maintenance
  onSessionExpired?: () => void
}) {
  const maintenanceToken = maintenance?.token
  const [filters, setFilters] = useState(defaults)
  const [queueIds, setQueueIds] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null)
  const [expired, setExpired] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setLoaded(false)
    setNotice(null)
    void request(maintenanceToken, undefined, controller.signal).then(data => {
      if (controller.signal.aborted) return
      setFilters(data.webhook ?? defaults)
      setQueueIds(data.webhook?.queues.join(', ') ?? '')
      setLoaded(true)
    }).catch(err => {
      if (controller.signal.aborted) return
      if (err instanceof ExpiredSession) setExpired(true)
      else setNotice({ text: 'Falha ao carregar o webhook.', error: true })
    })
    return () => controller.abort()
  }, [maintenanceToken, reload])

  useEffect(() => {
    if (!expired) return
    if (onSessionExpired) onSessionExpired()
    else void endSession()
  }, [expired, onSessionExpired])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const ids = queueIds.trim() ? queueIds.trim().split(/[\s,]+/) : []
    if (ids.length > 500 || ids.some(id => !/^[0-9]+$/.test(id) || Number(id) < 1 || Number(id) > 2147483647)) {
      setNotice({ text: 'Informe até 500 IDs de filas válidos, separados por vírgulas.', error: true })
      return
    }
    setNotice(null)
    setBusy(true)
    try {
      const { webhook } = await request(maintenanceToken, { ...filters, queues: ids.map(Number) })
      if (webhook) {
        setFilters(webhook)
        setQueueIds(webhook.queues.join(', '))
      }
      setNotice({ text: 'Configuração do webhook salva.', error: false })
    } catch (err) {
      if (err instanceof ExpiredSession) setExpired(true)
      else setNotice({ text: err instanceof Error ? err.message : 'Falha ao salvar o webhook.', error: true })
    } finally {
      setBusy(false)
    }
  }

  if (expired && !maintenance) return <Navigate to="/login" replace />

  return (
    <div className="min-h-screen bg-gray-50">
      <PanelHeader maintenanceName={maintenance?.name} />
      <main className="container py-8">
        <Link className="btn btn-secondary btn-sm mb-6" to={maintenance ? '/admin' : '/'}>Voltar à empresa</Link>
        <h1 className="page-title">Webhook da empresa</h1>
        <p className="page-subtitle mb-6">
          {maintenance && <strong>{maintenance.name}. </strong>}
          Envie uma notificação por mensagem elegível, independentemente do atendente responsável.
        </p>
        {notice && <div className={`alert ${notice.error ? 'alert-error' : 'alert-success'} mb-6`}
          role={notice.error ? 'alert' : 'status'}>{notice.text}</div>}
        <div className="card">
          <div className="card-body">
            {!loaded ? (
              notice?.error ? <button type="button" className="btn btn-secondary" onClick={() => setReload(n => n + 1)}>
                Tentar novamente
              </button> : <p role="status">Carregando configuração…</p>
            ) : (
              <form onSubmit={save}>
                <div className="form-group">
                  <label className="form-label required" htmlFor="webhook-url">URL do webhook</label>
                  <input id="webhook-url" className="form-input" type="url" placeholder="https://integracao.exemplo.com/webhook"
                    autoComplete="off" required maxLength={2048} value={filters.url} disabled={busy}
                    onChange={e => setFilters({ ...filters, url: e.target.value })} aria-describedby="webhook-help" />
                  <p className="text-sm text-gray-500" id="webhook-help">Use um endereço HTTPS público autorizado a receber mensagens, dados do contato e links de mídia.</p>
                </div>
                <label className="form-checkbox mb-6">
                  <input type="checkbox" checked={filters.enabled} disabled={busy}
                    onChange={e => setFilters({ ...filters, enabled: e.target.checked })} />
                  Ativar webhook
                </label>
                <fieldset className="form-group">
                  <legend className="form-label">Status do ticket</legend>
                  <label className="form-checkbox">
                    <input type="checkbox" checked={filters.notifyOpen} disabled={busy}
                      onChange={e => setFilters({ ...filters, notifyOpen: e.target.checked })} />
                    Em atendimento (open)
                  </label>
                  <label className="form-checkbox">
                    <input type="checkbox" checked={filters.notifyPending} disabled={busy}
                      onChange={e => setFilters({ ...filters, notifyPending: e.target.checked })} />
                    Aguardando (pending)
                  </label>
                </fieldset>
                <div className="form-group">
                  <label className="form-label" htmlFor="webhook-queues">IDs das filas</label>
                  <input className="form-input" id="webhook-queues" value={queueIds} disabled={busy}
                    placeholder="Ex. 2, 4, 7" onChange={e => setQueueIds(e.target.value)} aria-describedby="webhook-queues-help" />
                  <p className="text-sm text-gray-500" id="webhook-queues-help">Separe os IDs do Ticketz por vírgulas. Vazio inclui todas as filas.</p>
                </div>
                <label className="form-checkbox mb-6">
                  <input type="checkbox" checked={filters.notifyWithoutQueue} disabled={busy}
                    onChange={e => setFilters({ ...filters, notifyWithoutQueue: e.target.checked })} />
                  Incluir tickets sem fila
                </label>
                <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Salvando…' : 'Salvar webhook'}</button>
              </form>
            )}
          </div>
        </div>
      </main>
    </div>
  )
}

class ExpiredSession extends Error {}

async function request(maintenanceToken?: string, settings?: Settings, signal?: AbortSignal): Promise<Response> {
  const response = await fetch('/api/company/webhook', {
    method: settings ? 'PUT' : 'GET',
    headers: {
      ...sessionHeaders(),
      ...(maintenanceToken && { Authorization: 'Bearer ' + maintenanceToken }),
      ...(settings && { 'Content-Type': 'application/json' })
    },
    body: settings ? JSON.stringify(settings) : undefined,
    cache: 'no-store',
    signal
  })
  if (response.status === 401) throw new ExpiredSession()
  const data = await response.json()
  if (!response.ok) throw new Error(data.error ?? 'Falha ao acessar o webhook.')
  return data
}
