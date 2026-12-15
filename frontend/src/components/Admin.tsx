import PanelHeader from './PanelHeader'
import { sessionHeaders, endSession } from '../session'
import React, { useEffect, useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import Users from './Users'
import Webhook from './Webhook'

// Modal component using the design system
function Modal({ title, isOpen, onClose, children, busy }: {
  title: string
  isOpen: boolean
  onClose: () => void
  children: React.ReactNode
  busy: boolean
}) {
  if (!isOpen) return null

  return (
    <div className="modal-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2 id="modal-title" className="modal-title">{title}</h2>
          <button type="button" className="modal-close" onClick={onClose} disabled={busy} aria-label="Fechar">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  )
}

type Company = { 
  id: number; 
  name: string; 
  ticketz_company_id: number; 
  admin_count: number; 
  ticketz?: { fromEnv: boolean; connected: boolean } 
}

type CompanyAdmin = { id: number; email: string }

export default function Admin() {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const token = sessionStorage.getItem('netpush_panel_session')
  const role = sessionStorage.getItem('netpush_panel_role')
  
  // Companies state
  const [companies, setCompanies] = useState<Company[] | null>(null)
  const [selectedId, setSelectedId] = useState('')
  
  // Modals state
  const [registerMode, setRegisterMode] = useState<'new' | 'admin' | null>(null)
  const [maintenance, setMaintenance] = useState<{ token: string; name: string } | null>(null)
  const [accounts, setAccounts] = useState<{ company: Company; admins: CompanyAdmin[] } | null>(null)
  const [editingCompany, setEditingCompany] = useState<number | null>(null)
  
  // Form state
  const [updateIntegration, setUpdateIntegration] = useState(false)
  const [integrationEmail, setIntegrationEmail] = useState('')
  const [integrationPassword, setIntegrationPassword] = useState('')
  const [adminId, setAdminId] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [editedName, setEditedName] = useState('')
  const [editedTicketzId, setEditedTicketzId] = useState('')
  const [editedEmail, setEditedEmail] = useState('')
  const [name, setName] = useState('')
  const [ticketzId, setTicketzId] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [useTicketzLogin, setUseTicketzLogin] = useState(false)
  
  // UI state
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  const selected = companies?.find(company => String(company.id) === selectedId)
  const companyId = registerMode === 'admin' ? selectedId : ''

  function signOut() {
    void endSession()
    navigate('/login', { replace: true })
  }

  async function request<T>(body?: object, path = '', method = body ? 'POST' : 'GET'): Promise<T> {
    const response = await fetch('/api/admin/companies' + path, {
      method,
      headers: { ...sessionHeaders(), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store'
    })
    if (sessionStorage.getItem('netpush_panel_session') !== token) throw new Error('Sessão alterada.')
    if (response.status === 401) signOut()
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || 'Falha ao acessar as empresas.')
    return data
  }

  async function loadCompanies() {
    const data = await request<{ companies: Company[] }>()
    setCompanies(data.companies)
  }

  useEffect(() => {
    if (token && role === 'superadmin') {
      void loadCompanies().catch(err => setError(err.message))
    }
  }, [token, role, navigate])

  if (!token) return <Navigate to="/login" replace />
  if (role !== 'superadmin') return <Navigate to="/" replace />

  function returnToAdmin() {
    setMaintenance(null)
    navigate('/admin', { replace: true })
  }

  if (pathname === '/admin/webhook') {
    return maintenance
      ? <Webhook maintenance={maintenance} onSessionExpired={returnToAdmin} />
      : <Navigate to="/admin" replace />
  }
  if (maintenance) return <Users maintenance={maintenance} onReturn={returnToAdmin} />

  // Modal handlers
  function openRegistration(mode: 'new' | 'admin') {
    setError('')
    setSuccess('')
    setName(mode === 'admin' ? selected?.name ?? '' : '')
    setTicketzId(mode === 'admin' ? String(selected?.ticketz_company_id ?? '') : '')
    setEmail('')
    setPassword('')
    setUseTicketzLogin(false)
    setRegisterMode(mode)
  }

  function closeRegistration() {
    setRegisterMode(null)
    setIntegrationEmail('')
    setIntegrationPassword('')
    setPassword('')
    setError('')
  }

  function closeAccounts() {
    setAccounts(null)
    setEditingCompany(null)
    setAdminId('')
    setEditedEmail('')
    setUpdateIntegration(false)
    setIntegrationEmail('')
    setIntegrationPassword('')
    setNewPassword('')
    setConfirmation('')
  }

  async function openAccounts(company: Company, editing = false) {
    closeAccounts()
    setBusy(true)
    setError('')
    setSuccess('')
    try {
      const { admins } = await request<{ admins: CompanyAdmin[] }>(undefined, '/' + company.id + '/admins')
      setAccounts({ company, admins })
      if (admins.length === 1) {
        setAdminId(String(admins[0].id))
        setEditedEmail(admins[0].email)
      }
      if (editing) {
        setEditedName(company.name)
        setEditedTicketzId(String(company.ticketz_company_id))
        setEditingCompany(company.id)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao consultar administradores.')
    } finally { setBusy(false) }
  }

  async function updateCompany(company: Company) {
    setBusy(true)
    setError('')
    setSuccess('')
    try {
      const ticketzCompanyId = Number(editedTicketzId)
      if (ticketzCompanyId !== company.ticketz_company_id && !window.confirm(
        'Ao trocar o ID, as notificações serão pausadas. Revise os usuários e as filas e configure a conexão com o novo ID. Continuar?'
      )) return
      
      const result = await request<{ ticketzChanged: boolean }>({
        name: editedName.trim(), 
        ticketzCompanyId, 
        expectedTicketzCompanyId: company.ticketz_company_id,
        ...(adminId && { adminId: Number(adminId), adminEmail: editedEmail })
      }, '/' + company.id, 'PUT')
      
      let connectionMessage = ''
      if (updateIntegration && (!company.ticketz?.fromEnv || result.ticketzChanged)) {
        try {
          await request({ email: integrationEmail, password: integrationPassword }, '/' + company.id + '/ticketz', 'PUT')
          connectionMessage = ' Conexão Ticketz configurada.'
        } catch (err) {
          connectionMessage = ''
          setError('A empresa foi salva. ' + (err instanceof Error ? err.message : 'Falha ao configurar a conexão Ticketz.'))
        }
      }
      
      closeAccounts()
      setSuccess((result.ticketzChanged ? 'Vínculo atualizado. Revise os destinatários e as filas antes de reativar as notificações.'
        : 'Empresa atualizada.') + connectionMessage)
      await loadCompanies()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao atualizar empresa.')
    } finally { setBusy(false) }
  }

  async function accessCompany(company: Company) {
    setBusy(true)
    setError('')
    try {
      const data = await request<{ token: string }>({}, '/' + company.id + '/access')
      closeAccounts()
      setSuccess('')
      setMaintenance({ token: data.token, name: company.name })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao acessar a empresa.')
    } finally { setBusy(false) }
  }

  async function resetPassword(event: React.FormEvent) {
    event.preventDefault()
    if (!accounts || !adminId) return
    setSuccess('')
    if (confirmation !== newPassword) return setError('As senhas não coincidem.')
    setBusy(true)
    setError('')
    try {
      await request({ password: newPassword }, '/' + accounts.company.id + '/admins/' + adminId + '/password', 'PUT')
      closeAccounts()
      setSuccess('Senha alterada. O administrador precisa entrar novamente.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao alterar a senha.')
    } finally { setBusy(false) }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setSuccess('')
    try {
      const result = await request<{ company?: Company; pending?: boolean; ticketzResult?: string }>({
        companyId: companyId ? Number(companyId) : undefined, 
        name, 
        ticketzCompanyId: Number(ticketzId),
        adminEmail: email, 
        adminPassword: password,
        ...(useTicketzLogin && { ticketzEmail: integrationEmail.trim(), ticketzPassword: integrationPassword })
      })
      
      closeRegistration()
      if (result.company) setSelectedId(String(result.company.id))
      
      const messages = ['Administrador cadastrado.']
      if (result.pending) messages.push('Acesse como admin para concluir a ativação do ntfy.')
      if (result.ticketzResult === 'configured') messages.push('Login do Ticketz validado. Consulte o status da conexão em alguns segundos.')
      if (result.ticketzResult === 'fromEnv') messages.push('A conexão Ticketz desta empresa está configurada no servidor.')
      if (result.ticketzResult === 'invalid') setError('O administrador foi salvo no Netpush. Em Editar, confira a senha e use um administrador desta empresa no Ticketz.')
      if (result.ticketzResult === 'pending') setError('O administrador foi salvo no Netpush. Para concluir a captura, tente novamente em Editar.')
      
      setSuccess(messages.join(' '))
      setPassword('')
      setEmail('')
      setUseTicketzLogin(false)
      await loadCompanies()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao cadastrar.')
    } finally {
      setBusy(false)
    }
  }

  async function deleteCompany(company: Company) {
    if (!window.confirm(`Excluir definitivamente ${company.name}, seus administradores, destinatários e histórico no Netpush?`)) return
    setBusy(true)
    setError('')
    setSuccess('')
    try {
      await request(undefined, '/' + company.id, 'DELETE')
      setSelectedId('')
      setCompanies(current => current?.filter(item => item.id !== company.id) ?? [])
      setSuccess('Empresa excluída.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao excluir a empresa.')
    } finally { setBusy(false) }
  }

  async function deleteAdmin() {
    const admin = accounts?.admins.find(item => String(item.id) === adminId)
    if (!accounts || !admin || !window.confirm(`Excluir o acesso ao Netpush de ${admin.email}?`)) return
    setBusy(true)
    setError('')
    setSuccess('')
    try {
      await request(undefined, '/' + accounts.company.id + '/admins/' + admin.id, 'DELETE')
      closeAccounts()
      setSuccess('Administrador excluído.')
      await loadCompanies()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao excluir o administrador.')
    } finally { setBusy(false) }
  }

  const isModalOpen = Boolean(registerMode || accounts)

  return (
    <div className="min-h-screen bg-gray-50">
      <PanelHeader />

      {/* Main Content */}
      <main className="container py-8">
        {/* Page Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-8">
          <div>
            <h1 className="page-title">Empresas</h1>
            <p className="page-subtitle">Gerencie as empresas e seus administradores</p>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || companies === null}
            onClick={() => openRegistration('new')}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
            Cadastrar nova empresa
          </button>
        </div>

        {/* Notifications */}
        {!isModalOpen && error && (
          <div className="alert alert-error mb-6" role="alert">
            <svg className="alert-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <div className="alert-content">
              <p className="alert-message">{error}</p>
            </div>
            <button type="button" className="alert-close" onClick={() => setError('')} aria-label="Fechar">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
        )}

        {success && !isModalOpen && (
          <div className="alert alert-success mb-6" role="status">
            <svg className="alert-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <div className="alert-content">
              <p className="alert-message">{success}</p>
            </div>
            <button type="button" className="alert-close" onClick={() => setSuccess('')} aria-label="Fechar">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
        )}

        {/* Companies List/Selector */}
        {companies === null ? (
          <div className="card">
            <div className="card-body flex items-center justify-center py-12">
              <div className="flex flex-col items-center gap-4">
                <div className="spinner-lg" aria-hidden="true"></div>
                <p className="text-gray-500">Carregando empresas…</p>
              </div>
            </div>
          </div>
        ) : companies.length === 0 ? (
          <div className="card">
            <div className="card-body py-12">
              <div className="empty-state">
                <svg className="empty-state-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                </svg>
                <h3 className="empty-state-title">Nenhuma empresa cadastrada</h3>
                <p className="empty-state-message">Comece cadastrando a primeira empresa para gerenciar notificações do Ticketz.</p>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => openRegistration('new')}
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                  </svg>
                  Cadastrar primeira empresa
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* Company Selector */}
            <div className="card mb-6">
              <div className="card-body">
                <label htmlFor="company-select" className="form-label">Selecione uma empresa</label>
                <select
                  id="company-select"
                  value={selectedId}
                  disabled={busy}
                  onChange={event => {
                    setSelectedId(event.target.value)
                    setError('')
                    setSuccess('')
                  }}
                  className="form-input"
                >
                  <option value="">Selecione uma empresa</option>
                  {companies.map(company => (
                    <option key={company.id} value={company.id}>
                      {company.name} · Ticketz #{company.ticketz_company_id}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Selected Company Details */}
            {selected && (
              <div className="card">
                <div className="card-header">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <div>
                      <h2 className="card-title">{selected.name}</h2>
                      <p className="card-subtitle">
                        Ticketz #{selected.ticketz_company_id} · 
                        <span className={selected.ticketz?.connected ? 'badge badge-success' : 'badge badge-warning'}>
                          {selected.ticketz?.connected ? 'Conectado' : 'Sem conexão'}
                        </span>
                        {selected.ticketz?.fromEnv && (
                          <span className="badge badge-info ml-2">Configurado no servidor</span>
                        )}
                        <span className={selected.admin_count ? 'badge badge-success ml-2' : 'badge badge-warning ml-2'}>
                          {selected.admin_count ? 'Acesso administrativo cadastrado' : 'Sem administrador'}
                        </span>
                      </p>
                    </div>
                    <div className="btn-group flex-wrap">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy}
                        onClick={() => void accessCompany(selected)}
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                        </svg>
                        Acessar como admin
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={busy}
                        onClick={() => void openAccounts(selected, true)}
                      >
                        Editar
                      </button>
                      {selected.admin_count ? (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          disabled={busy}
                          onClick={() => void openAccounts(selected)}
                        >
                          Alterar senha
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          disabled={busy}
                          onClick={() => openRegistration('admin')}
                        >
                          Cadastrar administrador
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={busy}
                        onClick={() => void loadCompanies().catch(err => setError(err.message))}
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                        </svg>
                        Atualizar status
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger"
                        disabled={busy}
                        onClick={() => void deleteCompany(selected)}
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                        Excluir empresa
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {/* Accounts Modal - Editing Company or Changing Password */}
        <Modal
          title={(editingCompany ? 'Editar · ' : 'Alterar senha · ') + accounts?.company.name}
          isOpen={!!accounts}
          onClose={closeAccounts}
          busy={busy}
        >
          {error && (
            <div className="alert alert-error mb-4" role="alert">
              <svg className="alert-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
              </svg>
              <div className="alert-content">
                <p className="alert-message">{error}</p>
              </div>
            </div>
          )}

          {editingCompany && accounts ? (
            <form onSubmit={event => { event.preventDefault(); void updateCompany(accounts.company) }}>
              <div className="form-group">
                <label htmlFor="edited-name" className="form-label">Nome da empresa</label>
                <input
                  id="edited-name"
                  type="text"
                  required
                  maxLength={150}
                  value={editedName}
                  disabled={busy}
                  onChange={event => setEditedName(event.target.value)}
                  className="form-input"
                />
              </div>

              <div className="form-group">
                <label htmlFor="edited-ticketz-id" className="form-label">ID da empresa no Ticketz</label>
                <input
                  id="edited-ticketz-id"
                  type="number"
                  required
                  min={1}
                  max={2147483647}
                  value={editedTicketzId}
                  disabled={busy}
                  onChange={event => setEditedTicketzId(event.target.value)}
                  className="form-input"
                />
              </div>

              {accounts.admins.length > 0 && (
                <>
                  {accounts.admins.length > 1 && (
                    <div className="form-group">
                      <label htmlFor="admin-select" className="form-label">Administrador a editar</label>
                      <select
                        id="admin-select"
                        value={adminId}
                        disabled={busy}
                        onChange={event => {
                          setAdminId(event.target.value)
                          const admin = accounts.admins.find(a => String(a.id) === event.target.value)
                          setEditedEmail(admin?.email ?? '')
                        }}
                        className="form-select"
                      >
                        <option value="">Manter os e-mails atuais</option>
                        {accounts.admins.map(admin => (
                          <option key={admin.id} value={admin.id}>{admin.email}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  {adminId && (
                    <div className="form-group">
                      <label htmlFor="edited-email" className="form-label">E-mail de acesso ao Netpush</label>
                      <input
                        id="edited-email"
                        type="email"
                        required
                        maxLength={254}
                        value={editedEmail}
                        disabled={busy}
                        onChange={event => setEditedEmail(event.target.value)}
                        className="form-input"
                      />
                    </div>
                  )}
                </>
              )}

              {(!accounts.company.ticketz?.fromEnv || Number(editedTicketzId) !== accounts.company.ticketz_company_id) && (
                <fieldset className="card mb-4" style={{ borderColor: 'var(--color-primary-light)' }}>
                  <legend className="form-label">Conexão Ticketz</legend>
                  <div className="card-body pt-0">
                    <label className="form-checkbox">
                      <input
                        type="checkbox"
                        checked={updateIntegration}
                        disabled={busy}
                        onChange={event => setUpdateIntegration(event.target.checked)}
                      />
                      <span>Atualizar login da conexão</span>
                    </label>

                    {updateIntegration && (
                      <>
                        <div className="form-group">
                          <label htmlFor="integration-email" className="form-label">E-mail no Ticketz</label>
                          <input
                            id="integration-email"
                            type="email"
                            required
                            placeholder="Conta netpush da empresa"
                            value={integrationEmail}
                            disabled={busy}
                            autoComplete="off"
                            maxLength={254}
                            onChange={event => setIntegrationEmail(event.target.value)}
                            className="form-input"
                          />
                        </div>
                        <div className="form-group">
                          <label htmlFor="integration-password" className="form-label">Senha no Ticketz</label>
                          <input
                            id="integration-password"
                            type="password"
                            required
                            value={integrationPassword}
                            disabled={busy}
                            autoComplete="new-password"
                            maxLength={256}
                            onChange={event => setIntegrationPassword(event.target.value)}
                            className="form-input"
                          />
                        </div>
                      </>
                    )}
                  </div>
                </fieldset>
              )}

              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={closeAccounts}>
                  Cancelar
                </button>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  Salvar alterações
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={resetPassword}>
              {accounts?.admins.length ? (
                <>
                  <div className="form-group">
                    <label htmlFor="admin-password-select" className="form-label">Administrador do Netpush</label>
                    <select
                      id="admin-password-select"
                      required
                      disabled={busy}
                      value={adminId}
                      onChange={event => {
                        setAdminId(event.target.value)
                        setNewPassword('')
                        setConfirmation('')
                      }}
                      className="form-select"
                    >
                      <option value="">Selecione o login</option>
                      {accounts.admins.map(admin => (
                        <option key={admin.id} value={admin.id}>{admin.email}</option>
                      ))}
                    </select>
                  </div>

                  <div className="form-group">
                    <label htmlFor="new-password" className="form-label required">Nova senha (6 a 256 caracteres)</label>
                    <input
                      id="new-password"
                      type="password"
                      required
                      autoComplete="new-password"
                      minLength={6}
                      maxLength={256}
                      disabled={busy || !adminId}
                      value={newPassword}
                      onChange={event => setNewPassword(event.target.value)}
                      className="form-input"
                    />
                  </div>

                  <div className="form-group">
                    <label htmlFor="confirm-password" className="form-label required">Confirme a nova senha</label>
                    <input
                      id="confirm-password"
                      type="password"
                      required
                      autoComplete="new-password"
                      maxLength={256}
                      disabled={busy || !adminId}
                      value={confirmation}
                      onChange={event => setConfirmation(event.target.value)}
                      className="form-input"
                    />
                  </div>

                  <p className="form-help">Ao salvar, as sessões deste administrador serão encerradas.</p>

                  <div className="modal-footer">
                    <button type="button" className="btn btn-secondary" disabled={busy} onClick={closeAccounts}>
                      Cancelar
                    </button>
                    <button type="button" className="btn btn-danger" disabled={busy || !adminId} onClick={() => void deleteAdmin()}>
                      Excluir administrador
                    </button>
                    <button type="submit" className="btn btn-primary" disabled={busy || !adminId}>
                      Salvar nova senha
                    </button>
                  </div>
                </>
              ) : (
                <div className="text-center py-8">
                  <p className="text-gray-500">Use a opção Cadastrar administrador para criar o acesso da empresa.</p>
                  <button type="button" className="btn btn-secondary mt-4" onClick={closeAccounts}>Cancelar</button>
                </div>
              )}
            </form>
          )}
        </Modal>

        {/* Registration Modal */}
        <Modal
          title={registerMode === 'new' ? 'Cadastrar nova empresa' : 'Cadastrar administrador'}
          isOpen={!!registerMode}
          onClose={closeRegistration}
          busy={busy}
        >
          {error && (
            <div className="alert alert-error mb-4" role="alert">
              <svg className="alert-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
              </svg>
              <div className="alert-content">
                <p className="alert-message">{error}</p>
              </div>
            </div>
          )}

          <form onSubmit={save}>
            {registerMode === 'new' ? (
              <>
                <div className="form-group">
                  <label htmlFor="company-name" className="form-label required">Nome da empresa</label>
                  <input
                    id="company-name"
                    type="text"
                    required
                    maxLength={150}
                    disabled={busy}
                    value={name}
                    onChange={event => setName(event.target.value)}
                    className="form-input"
                    placeholder="Ex: Minha Empresa"
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="company-ticketz-id" className="form-label required">ID da empresa no Ticketz</label>
                  <input
                    id="company-ticketz-id"
                    type="number"
                    required
                    min={1}
                    max={2147483647}
                    disabled={busy}
                    value={ticketzId}
                    onChange={event => setTicketzId(event.target.value)}
                    className="form-input"
                    placeholder="Ex: 1"
                  />
                </div>
              </>
            ) : (
              <p className="text-gray-600">{selected?.name}</p>
            )}

            <div className="form-group">
              <label htmlFor="admin-email" className="form-label required">E-mail do administrador</label>
              <input
                id="admin-email"
                type="email"
                required
                maxLength={254}
                disabled={busy}
                value={email}
                onChange={event => setEmail(event.target.value)}
                className="form-input"
                placeholder="admin@empresa.com"
              />
            </div>

            <div className="form-group">
              <label htmlFor="admin-password" className="form-label required">Senha do administrador (6 a 256 caracteres)</label>
              <input
                id="admin-password"
                type="password"
                autoComplete="new-password"
                required
                minLength={6}
                maxLength={256}
                disabled={busy}
                value={password}
                onChange={event => setPassword(event.target.value)}
                className="form-input"
              />
            </div>

            {registerMode === 'new' && (
              <label className="form-checkbox">
                <input
                  type="checkbox"
                  checked={useTicketzLogin}
                  disabled={busy}
                  onChange={event => setUseTicketzLogin(event.target.checked)}
                />
                <span>Configurar agora a conta de integração do Ticketz</span>
              </label>
            )}

            {useTicketzLogin && (
              <fieldset className="card mb-4" style={{ borderColor: 'var(--color-primary-light)' }}>
                <legend className="form-label">Conta netpush no Ticketz</legend>
                <div className="card-body pt-0">
                  <p className="form-help mb-4">Use um administrador dedicado à integração, com senha diferente da senha do painel.</p>
                  <div className="form-group">
                    <label htmlFor="ticketz-email" className="form-label required">E-mail no Ticketz</label>
                    <input
                      id="ticketz-email"
                      type="email"
                      required
                      disabled={busy}
                      autoComplete="off"
                      maxLength={254}
                      value={integrationEmail}
                      onChange={event => setIntegrationEmail(event.target.value)}
                      className="form-input"
                      placeholder="netpush@empresa.com"
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="ticketz-password" className="form-label required">Senha no Ticketz</label>
                    <input
                      id="ticketz-password"
                      type="password"
                      required
                      disabled={busy}
                      autoComplete="new-password"
                      maxLength={256}
                      value={integrationPassword}
                      onChange={event => setIntegrationPassword(event.target.value)}
                      className="form-input"
                    />
                  </div>
                </div>
              </fieldset>
            )}

            <div className="modal-footer">
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={closeRegistration}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy || companies === null}>
                {companyId ? 'Cadastrar administrador' : 'Cadastrar empresa e administrador'}
              </button>
            </div>
          </form>
        </Modal>
      </main>
    </div>
  )
}