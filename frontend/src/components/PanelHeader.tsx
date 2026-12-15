import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { endSession, sessionHeaders } from '../session'

type Identity = { email: string; role: 'superadmin' | 'company_admin'; companyName?: string }

export default function PanelHeader({ maintenanceName, onReturn }: {
  maintenanceName?: string
  onReturn?: () => void
}) {
  const navigate = useNavigate()
  const [identity, setIdentity] = useState<Identity | null>(null)
  const role = identity?.role ?? sessionStorage.getItem('netpush_panel_role')
  const label = role === 'superadmin' ? 'Superadmin' : 'Administrador da empresa'

  useEffect(() => {
    const controller = new AbortController()
    void fetch('/api/auth/me', { headers: sessionHeaders(), cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (response.ok && !controller.signal.aborted) setIdentity(await response.json())
      })
      .catch(() => {})
    return () => controller.abort()
  }, [])

  function signOut() {
    void endSession()
    navigate('/login', { replace: true })
  }

  return (
    <header className="panel-header bg-white border-b border-gray-200 sticky top-0 z-20">
      <div className="container panel-header-row">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-green-600 flex items-center justify-center">
            <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          </div>
          <span className="text-xl font-bold text-gray-900">Netpush</span>
        </div>
        <div className="panel-account">
          <div className="panel-identity text-sm">
            <strong>{label}</strong>
            {identity && <span>{identity.email}</span>}
            {(maintenanceName || identity?.companyName) && (
              <span>{maintenanceName ? 'Acessando como administrador de ' + maintenanceName : identity?.companyName}</span>
            )}
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={signOut}>Sair</button>
        </div>
      </div>
      {maintenanceName && onReturn && (
        <div className="container panel-return">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onReturn}>Voltar ao superadmin</button>
        </div>
      )}
    </header>
  )
}
