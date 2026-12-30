import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Lock,
  LogOut,
  RefreshCw,
  Send,
  ShieldAlert,
} from 'lucide-react';
import { LotusLogo } from '../ui/LotusLogo';
import { useAuth } from './AuthContext';

export const PrivateAccessGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    firebaseUser,
    accessStatus,
    accessRequest,
    loading,
    authError,
    signInWithGoogle,
    logout,
    refreshProfile,
    submitAccessRequest,
  } = useAuth();

  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  if (loading || accessStatus === 'loading') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0A0B0E] px-4 text-[#F1F2F4]">
        <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#12141A] p-8 text-center">
          <div className="mx-auto flex justify-center">
            <LotusLogo size={36} />
          </div>
          <p className="mt-4 font-display text-base font-semibold text-[#F1F2F4]">
            Verificando autorização de acesso...
          </p>
          <p className="mt-1.5 text-xs text-neutral-400">
            O LOTUS AI é um aplicativo privado. Aguarde a validação no servidor.
          </p>
        </div>
      </div>
    );
  }

  if (firebaseUser && accessStatus === 'active') {
    return <>{children}</>;
  }

  async function handleSubmitRequest(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setFeedback(null);
    const result = await submitAccessRequest(reason);
    setFeedback({ ok: result.ok, text: result.message });
    if (result.ok) {
      setReason('');
    }
    setSubmitting(false);
  }

  if (!firebaseUser || accessStatus === 'unauthenticated') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0A0B0E] px-4 py-10 text-[#F1F2F4]">
        <main className="w-full max-w-md rounded-2xl border border-white/10 bg-[#12141A] p-8">
          <div className="flex items-center gap-3">
            <LotusLogo size={32} />
            <div>
              <h1 className="font-display text-xl font-bold tracking-tight text-[#F1F2F4]">
                LOTUS AI
              </h1>
              <p className="text-[11px] uppercase tracking-wider text-[#E5C158]">
                Aplicativo Privado
              </p>
            </div>
          </div>

          <div className="mt-6 rounded-xl border border-white/8 bg-[#0D0F14] p-4">
            <div className="flex items-start gap-3">
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#D4AF37]" aria-hidden="true" />
              <div className="space-y-1 text-xs text-neutral-300">
                <p className="font-medium text-[#F1F2F4]">Acesso restrito a contas autorizadas</p>
                <p className="text-neutral-400">
                  O login com sua conta Google apenas identifica seu usuário. Novos cadastros ficam
                  em status <span className="font-mono text-[#E5C158]">pending</span> e exigem
                  aprovação explícita do proprietário para acessar o sistema.
                </p>
              </div>
            </div>
          </div>

          {authError && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-500/35 bg-red-950/30 p-3 text-xs text-red-200"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
              <span>{authError}</span>
            </div>
          )}

          <button
            type="button"
            onClick={signInWithGoogle}
            className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-[#D4AF37] px-5 py-3 text-sm font-semibold text-[#0A0B0E] transition-colors hover:bg-[#E5C158] cursor-pointer"
          >
            Entrar com Google
          </button>
        </main>
      </div>
    );
  }

  const isSuspended = accessStatus === 'suspended';
  const isRejected = accessStatus === 'rejected';
  const isError = accessStatus === 'error';

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#0A0B0E] px-4 py-10 text-[#F1F2F4]">
      <main className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#12141A] p-8 space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <LotusLogo size={30} />
            <div>
              <h1 className="font-display text-lg font-bold text-[#F1F2F4]">
                {isSuspended
                  ? 'Acesso revogado'
                  : isRejected
                    ? 'Solicitação recusada'
                    : isError
                      ? 'Não foi possível validar o acesso'
                      : 'Acesso pendente de aprovação'}
              </h1>
              <p className="text-xs text-neutral-400">{firebaseUser.email}</p>
            </div>
          </div>

          <span className="shrink-0 text-neutral-400">
            {isSuspended || isRejected || isError ? (
              <ShieldAlert className="h-5 w-5 text-red-400" aria-hidden="true" />
            ) : (
              <Clock className="h-5 w-5 text-[#E5C158]" aria-hidden="true" />
            )}
          </span>
        </div>

        <div className="rounded-xl border border-white/8 bg-[#0D0F14] p-4 text-xs text-neutral-300 space-y-2">
          {isSuspended && (
            <p>
              Esta conta está com status <span className="font-mono text-red-300">suspended</span>.
              Seu acesso foi revogado pelo proprietário do LOTUS AI.
            </p>
          )}
          {isRejected && (
            <p>
              Sua solicitação anterior foi marcada como{' '}
              <span className="font-mono text-red-300">rejected</span>. Você pode enviar uma nova
              justificativa abaixo para reavaliação do proprietário.
            </p>
          )}
          {isError && (
            <p>{authError ?? 'Erro temporário ao confirmar suas permissões no servidor.'}</p>
          )}
          {!isSuspended && !isRejected && !isError && (
            <p>
              Sua conta está autenticada no Firebase, mas ainda aguarda liberação manual com status{' '}
              <span className="font-mono text-[#E5C158]">pending</span>. Todas as rotas privadas
              permanecem bloqueadas até aprovação explícita do super administrador.
            </p>
          )}

          {accessRequest?.reason && (
            <p className="border-t border-white/8 pt-2 text-neutral-400">
              Última justificativa enviada: <span className="text-neutral-200">{accessRequest.reason}</span>
            </p>
          )}
          {accessRequest?.reviewNote && (
            <p className="text-neutral-400">
              Observação do proprietário: <span className="text-neutral-200">{accessRequest.reviewNote}</span>
            </p>
          )}
        </div>

        {(accessStatus === 'pending' || accessStatus === 'rejected') && (
          <form onSubmit={handleSubmitRequest} className="space-y-3">
            <label htmlFor="access-request-reason" className="block text-xs font-medium text-neutral-300">
              {accessRequest?.reason
                ? 'Atualizar justificativa da solicitação'
                : 'Solicitar aprovação ao proprietário'}
            </label>
            <textarea
              id="access-request-reason"
              rows={3}
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Explique brevemente quem você é e o motivo da solicitação de acesso."
              className="w-full rounded-xl border border-white/12 bg-[#0A0B0E] px-3.5 py-2.5 text-xs text-[#F1F2F4] placeholder:text-neutral-600 focus:border-[#D4AF37]/60 focus:outline-none"
            />
            {feedback && (
              <div
                role="status"
                className={`flex items-start gap-2 rounded-lg border p-3 text-xs ${
                  feedback.ok
                    ? 'border-emerald-500/35 bg-emerald-950/30 text-emerald-200'
                    : 'border-red-500/35 bg-red-950/30 text-red-200'
                }`}
              >
                {feedback.ok ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                <span>{feedback.text}</span>
              </div>
            )}
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#D4AF37] px-4 py-2.5 text-xs font-semibold text-[#0A0B0E] transition-colors hover:bg-[#E5C158] disabled:opacity-60 cursor-pointer"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{submitting ? 'Enviando...' : 'Enviar solicitação de acesso'}</span>
            </button>
          </form>
        )}

        <div className="flex flex-col gap-2.5 border-t border-white/8 pt-4 sm:flex-row">
          <button
            type="button"
            onClick={() => void refreshProfile()}
            className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-white/12 bg-[#181B22] px-4 py-2.5 text-xs font-medium text-neutral-200 hover:border-[#D4AF37]/50 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Verificar status</span>
          </button>
          <button
            type="button"
            onClick={() => void logout()}
            className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-white/12 bg-transparent px-4 py-2.5 text-xs font-medium text-neutral-400 hover:text-white cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Sair</span>
          </button>
        </div>
      </main>
    </div>
  );
};
