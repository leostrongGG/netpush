import React, { useState } from 'react'

export type LocalAccount = {
  reader: string | null
  topic: string | null
  pending: boolean
  password?: string
}

type Props = {
  account: LocalAccount
  server: string
  active: boolean
  busy: boolean
  onChange: (action: 'create' | 'password' | 'rotate') => void
  onDismiss: () => void
}

function CopyField({ label, value }: { label: string; value: string }) {
  const [status, setStatus] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setStatus('Copiado')
      setTimeout(() => setStatus(''), 2500)
    } catch {
      setStatus('Selecione o texto para copiar')
    }
  }
  return (
    <div className="flex flex-col sm:flex-row sm:items-center gap-3 p-4 bg-gray-50 rounded-lg">
      <label className="form-label mb-0 sm:w-32 flex-shrink-0">{label}</label>
      <div className="flex-1 flex items-center gap-2">
        <input
          readOnly
          value={value}
          onFocus={event => event.target.select()}
          className="form-input bg-white font-mono text-sm"
        />
        <button
          type="button"
          aria-label={'Copiar ' + label}
          onClick={copy}
          className="btn btn-secondary btn-sm flex-shrink-0"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 012-2h10a2 2 0 012 2v1M8 5a2 2 0 002 2h10a2 2 0 002-2v-1" />
          </svg>
          <span className="hidden sm:inline">Copiar</span>
        </button>
        {status && <span className="text-xs text-green-600">{status}</span>}
      </div>
    </div>
  )
}

export default function ManagedAccount({ account, server, active, busy, onChange, onDismiss }: Props) {
  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">{active ? 'Acesso ao app ntfy' : 'Preparar acesso ao ntfy local'}</h2>
      </div>
      <div className="card-body space-y-4">
        {!active && (
          <p className="text-sm text-gray-600">Configure o celular antes de mudar o servidor da empresa.</p>
        )}

        <CopyField label="Servidor" value={server} />

        {account.reader && account.topic && (
          <>
            <CopyField label="Usuário de leitura" value={account.reader} />
            <CopyField label="Tópico" value={account.topic} />
          </>
        )}

        {account.password && (
          <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg">
            <CopyField label="Senha de leitura" value={account.password} />
            <p className="text-sm text-amber-800 mt-2">
              Copie agora. Ao fechar ou selecionar outro usuário, será preciso redefinir a senha para obter outra.
            </p>
            <button
              type="button"
              onClick={onDismiss}
              className="btn btn-ghost btn-sm mt-2"
            >
              Ocultar senha
            </button>
          </div>
        )}

        {account.pending && (
          <div className="alert alert-warning">
            <svg className="alert-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <div className="alert-content">
              <p className="alert-message">Configuração pendente. Tente novamente para concluir.</p>
            </div>
          </div>
        )}

        {!account.reader || account.pending ? (
          <button
            type="button"
            className="btn btn-primary w-full sm:w-auto"
            disabled={busy}
            onClick={() => onChange('create')}
          >
            {account.pending ? 'Concluir configuração' : 'Criar acesso individual'}
          </button>
        ) : (
          <>
            <p className="text-sm text-gray-600">No app ntfy, adicione o servidor com este usuário e senha e assine o tópico acima.</p>
            <div className="btn-group flex-wrap">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => {
                  if (window.confirm('O tópico anterior será desativado. Será preciso assinar o novo tópico no celular. Continuar?')) onChange('rotate')
                }}
              >
                Gerar novo tópico
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => {
                  if (window.confirm('O usuário terá que atualizar a senha no aplicativo ntfy. Continuar?')) onChange('password')
                }}
              >
                Redefinir senha de leitura
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
