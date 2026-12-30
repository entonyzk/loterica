import React, { useCallback, useEffect, useState } from 'react';
import { Check, Lock, RefreshCw, Shield, UserX, X } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';

interface ManagedUserItem {
  id: number;
  uid: string;
  name: string;
  email: string;
  status: string;
  role: string;
  createdAt: string;
  updatedAt: string;
  accessRequest: {
    status: string;
    reason: string | null;
    reviewNote: string | null;
    requestedAt: string | null;
    reviewedAt: string | null;
  } | null;
}

type StatusFilter = 'all' | 'pending' | 'active' | 'rejected' | 'suspended';
type AssignableRole = 'user' | 'analyst' | 'admin';

const FILTER_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'pending', label: 'Pendentes' },
  { value: 'active', label: 'Ativos' },
  { value: 'rejected', label: 'Recusados' },
  { value: 'suspended', label: 'Suspensos' },
  { value: 'all', label: 'Todos' },
];

export const AccessManagementPanel: React.FC = () => {
  const { profile, authFetch } = useAuth();
  const isSuperAdmin = profile?.role === 'super_admin';

  const [filter, setFilter] = useState<StatusFilter>('pending');
  const [usersList, setUsersList] = useState<ManagedUserItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyUserId, setBusyUserId] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);
  const [roleDrafts, setRoleDrafts] = useState<Record<number, AssignableRole>>({});
  const [noteDrafts, setNoteDrafts] = useState<Record<number, string>>({});

  const loadUsers = useCallback(async () => {
    if (!isSuperAdmin) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const qs = filter === 'all' ? '' : `?status=${encodeURIComponent(filter)}`;
      const res = await authFetch(`/api/admin/users${qs}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.message || 'Não foi possível carregar os usuários.');
      }
      const items: ManagedUserItem[] = Array.isArray(data.items) ? data.items : [];
      setUsersList(items);
      const nextDrafts: Record<number, AssignableRole> = {};
      for (const item of items) {
        if (item.role === 'user' || item.role === 'analyst' || item.role === 'admin') {
          nextDrafts[item.id] = item.role;
        }
      }
      setRoleDrafts(nextDrafts);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Erro ao consultar usuários.');
    } finally {
      setLoading(false);
    }
  }, [isSuperAdmin, filter, authFetch]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  async function executeAction(
    targetUser: ManagedUserItem,
    action: 'approve' | 'reject' | 'revoke'
  ) {
    setBusyUserId(targetUser.id);
    setErrorMessage(null);
    setFeedbackMessage(null);
    try {
      const note = noteDrafts[targetUser.id]?.trim() || undefined;
      const bodyPayload =
        action === 'approve'
          ? { role: roleDrafts[targetUser.id] ?? 'user', ...(note ? { note } : {}) }
          : note
            ? { note }
            : {};

      const res = await authFetch(`/api/admin/users/${targetUser.id}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.message || 'Operação não permitida.');
      }
      setFeedbackMessage(
        action === 'approve'
          ? `Acesso aprovado para ${targetUser.email}.`
          : action === 'reject'
            ? `Solicitação recusada para ${targetUser.email}.`
            : `Acesso revogado para ${targetUser.email}.`
      );
      await loadUsers();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Erro ao atualizar acesso.');
    } finally {
      setBusyUserId(null);
    }
  }

  async function updateRole(targetUser: ManagedUserItem) {
    setBusyUserId(targetUser.id);
    setErrorMessage(null);
    setFeedbackMessage(null);
    try {
      const role = roleDrafts[targetUser.id] ?? 'user';
      const note = noteDrafts[targetUser.id]?.trim() || undefined;
      const res = await authFetch(`/api/admin/users/${targetUser.id}/role`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role, ...(note ? { note } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.message || 'Não foi possível alterar o papel.');
      }
      setFeedbackMessage(`Papel de ${targetUser.email} atualizado para ${role}.`);
      await loadUsers();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Erro ao alterar papel.');
    } finally {
      setBusyUserId(null);
    }
  }

  return (
    <section className="rounded-xl border border-white/8 bg-[#12141A] p-6 space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="flex items-center gap-2 font-display text-base font-semibold text-[#F1F2F4]">
            <Shield className="h-4 w-4 text-[#E5C158]" aria-hidden="true" />
            <span>Gestão de Acesso Privado (Exclusivo `super_admin`)</span>
          </h2>
          <p className="mt-0.5 text-xs text-neutral-400">
            Aprove, recuse ou revogue contas explicitamente. Somente o super administrador possui
            permissão no backend para gerenciar acessos.
          </p>
        </div>

        {isSuperAdmin && (
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadUsers()}
            className="inline-flex h-9 items-center gap-2 self-start rounded-lg border border-white/12 bg-[#181B22] px-3 text-xs font-medium text-neutral-200 hover:border-[#D4AF37]/50 disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Atualizar</span>
          </button>
        )}
      </div>

      {!isSuperAdmin ? (
        <div className="flex items-start gap-3 border-t border-white/8 pt-4 text-xs text-neutral-300">
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#D4AF37]" aria-hidden="true" />
          <p>
            Seu papel atual é <span className="font-mono text-[#E5C158]">{profile?.role ?? 'user'}</span>.
            Aprovar, recusar ou revogar usuários é restrito exclusivamente ao{' '}
            <span className="font-mono text-[#E5C158]">super_admin</span>.
          </p>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-2 border-t border-white/8 pt-4">
            {FILTER_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setFilter(opt.value)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                  filter === opt.value
                    ? 'border-[#D4AF37]/60 bg-[#181B22] text-[#E5C158]'
                    : 'border-white/10 bg-[#0D0F14] text-neutral-400 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {errorMessage && (
            <p role="alert" className="rounded-lg border border-red-500/35 bg-red-950/30 p-3 text-xs text-red-200">
              {errorMessage}
            </p>
          )}
          {feedbackMessage && (
            <p role="status" className="rounded-lg border border-emerald-500/35 bg-emerald-950/30 p-3 text-xs text-emerald-200">
              {feedbackMessage}
            </p>
          )}

          {loading && usersList.length === 0 ? (
            <p className="py-4 text-xs text-neutral-400">Carregando usuários...</p>
          ) : usersList.length === 0 ? (
            <p className="py-4 text-xs text-neutral-400">
              Nenhum usuário encontrado para o filtro selecionado.
            </p>
          ) : (
            <div className="space-y-3">
              {usersList.map((item) => {
                const isSelf = item.id === profile?.id;
                const isTargetOwner = item.role === 'super_admin';
                const disabled = busyUserId === item.id || isSelf || isTargetOwner;
                return (
                  <article
                    key={item.id}
                    className="rounded-xl border border-white/8 bg-[#0D0F14] p-4 space-y-3"
                  >
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-[#F1F2F4] truncate">{item.name}</p>
                        <p className="text-xs text-neutral-400 truncate">{item.email}</p>
                        {item.accessRequest?.reason && (
                          <p className="mt-1.5 text-xs text-neutral-300">
                            Justificativa: <span className="text-neutral-200">{item.accessRequest.reason}</span>
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2 text-[11px] font-mono">
                        <span className="rounded border border-white/12 px-2 py-0.5 text-neutral-300">
                          {item.status}
                        </span>
                        <span className="rounded border border-[#D4AF37]/30 px-2 py-0.5 text-[#E5C158]">
                          {item.role}
                        </span>
                      </div>
                    </div>

                    {!isSelf && !isTargetOwner && (
                      <div className="flex flex-col gap-2 border-t border-white/6 pt-3 lg:flex-row lg:items-center">
                        <input
                          type="text"
                          value={noteDrafts[item.id] ?? ''}
                          onChange={(e) =>
                            setNoteDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                          }
                          placeholder="Observação opcional"
                          maxLength={400}
                          className="h-8 flex-1 rounded-lg border border-white/12 bg-[#0A0B0E] px-2.5 text-xs text-[#F1F2F4] placeholder:text-neutral-600 focus:border-[#D4AF37]/60 focus:outline-none"
                        />
                        <select
                          aria-label={`Papel de ${item.email}`}
                          value={roleDrafts[item.id] ?? 'user'}
                          onChange={(e) =>
                            setRoleDrafts((prev) => ({
                              ...prev,
                              [item.id]: e.target.value as AssignableRole,
                            }))
                          }
                          className="h-8 rounded-lg border border-white/12 bg-[#0A0B0E] px-2.5 text-xs text-neutral-200 focus:border-[#D4AF37]/60 focus:outline-none"
                        >
                          <option value="user">user</option>
                          <option value="analyst">analyst</option>
                          <option value="admin">admin</option>
                        </select>

                        <div className="flex flex-wrap gap-2">
                          {item.status !== 'active' && (
                            <button
                              type="button"
                              disabled={disabled}
                              onClick={() => void executeAction(item, 'approve')}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#D4AF37] px-3 text-xs font-semibold text-[#0A0B0E] hover:bg-[#E5C158] disabled:opacity-50 cursor-pointer"
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Aprovar</span>
                            </button>
                          )}
                          {item.status === 'active' && (
                            <>
                              <button
                                type="button"
                                disabled={disabled}
                                onClick={() => void updateRole(item)}
                                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-[#181B22] px-3 text-xs font-medium text-neutral-200 hover:border-[#D4AF37]/50 disabled:opacity-50 cursor-pointer"
                              >
                                Salvar papel
                              </button>
                              <button
                                type="button"
                                disabled={disabled}
                                onClick={() => void executeAction(item, 'revoke')}
                                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-950/30 px-3 text-xs font-medium text-red-200 hover:border-red-400 disabled:opacity-50 cursor-pointer"
                              >
                                <UserX className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Revogar</span>
                              </button>
                            </>
                          )}
                          {item.status === 'pending' && (
                            <button
                              type="button"
                              disabled={disabled}
                              onClick={() => void executeAction(item, 'reject')}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-950/30 px-3 text-xs font-medium text-red-200 hover:border-red-400 disabled:opacity-50 cursor-pointer"
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Recusar</span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
};
