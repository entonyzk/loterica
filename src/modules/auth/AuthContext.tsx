import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  getRedirectResult,
  onIdTokenChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import { auth, googleAuthProvider } from '../../lib/firebase';
import { authenticatedFetch } from './auth-fetch';

export interface UserProfileData {
  id: number;
  uid: string;
  name: string;
  email: string;
  status: string;
  role: string;
  createdAt: string;
  updatedAt: string;
}

export interface ActivitySummary {
  analysesCount: number;
  simulationsCount: number;
  betsCount: number;
}

export interface AuthFetchExtraOptions {
  allowNonIdempotentRetry?: boolean;
}

interface AuthContextValue {
  firebaseUser: User | null;
  profile: UserProfileData | null;
  activity: ActivitySummary | null;
  idToken: string | null;
  loading: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  getFreshIdToken: (forceRefresh?: boolean) => Promise<string | null>;
  authFetch: (
    input: RequestInfo | URL,
    init?: RequestInit,
    options?: AuthFetchExtraOptions
  ) => Promise<Response>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function isNativeCapacitorRuntime(): boolean {
  try {
    return typeof Capacitor?.isNativePlatform === 'function' && Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [idToken, setIdToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<UserProfileData | null>(null);
  const [activity, setActivity] = useState<ActivitySummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  const inFlightSyncRef = useRef<{ token: string; promise: Promise<void> } | null>(null);
  const activeUserRef = useRef<User | null>(null);
  const activeTokenRef = useRef<string | null>(null);
  const syncedUidRef = useRef<string | null>(null);

  const clearSessionState = useCallback((errorMessage?: string) => {
    activeUserRef.current = null;
    activeTokenRef.current = null;
    syncedUidRef.current = null;
    setIdToken(null);
    setProfile(null);
    setActivity(null);
    if (errorMessage) {
      setAuthError(errorMessage);
    }
  }, []);

  const getFreshIdToken = useCallback(
    async (forceRefresh = false): Promise<string | null> => {
      const currentUser = activeUserRef.current ?? auth.currentUser;
      if (!currentUser) return null;
      try {
        const refreshed = await currentUser.getIdToken(forceRefresh);
        if (activeUserRef.current?.uid === currentUser.uid || auth.currentUser?.uid === currentUser.uid) {
          activeTokenRef.current = refreshed;
          setIdToken(refreshed);
        }
        return refreshed;
      } catch (err) {
        console.error('Failed to refresh ID token:', err);
        return null;
      }
    },
    []
  );

  const handleInvalidSession = useCallback(async () => {
    try {
      await signOut(auth);
    } catch (signOutErr) {
      console.error('Error signing out after invalid session:', signOutErr);
    }
    clearSessionState('Sua sessão expirou ou foi revogada. Faça login novamente para continuar.');
  }, [clearSessionState]);

  const syncProfileWithBackend = useCallback(
    async (token: string, expectedUid?: string) => {
      const existing = inFlightSyncRef.current;
      if (existing && existing.token === token) {
        return existing.promise;
      }

      const runSync = async () => {
        const maxAttempts = 3;
        const transientStatuses = new Set([502, 503, 504]);

        try {
          for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
            const response = await authenticatedFetch(
              '/api/users/profile',
              { method: 'GET' },
              {
                token,
                refreshToken: () => getFreshIdToken(true),
                onSessionInvalid: handleInvalidSession,
              }
            );

            if (expectedUid && activeUserRef.current?.uid !== expectedUid) {
              return;
            }

            if (response.ok) {
              const data = await response.json();
              setProfile(data.profile ?? null);
              setActivity(data.activitySummary ?? null);
              setAuthError(null);
              if (expectedUid) {
                syncedUidRef.current = expectedUid;
              }
              return;
            }

            if (transientStatuses.has(response.status) && attempt < maxAttempts) {
              await new Promise((resolve) => setTimeout(resolve, attempt * 800));
              continue;
            }

            if (response.status === 401) {
              return;
            }

            const errData = await response.json().catch(() => ({}));
            const message =
              typeof errData?.message === 'string' && errData.message.trim()
                ? errData.message
                : `Falha ao sincronizar perfil com o banco de dados (HTTP ${response.status}).`;
            throw new Error(message);
          }
        } catch (err) {
          console.error('Profile sync error:', err);
          setAuthError(err instanceof Error ? err.message : 'Erro ao sincronizar perfil.');
        } finally {
          if (inFlightSyncRef.current?.token === token) {
            inFlightSyncRef.current = null;
          }
        }
      };

      const promise = runSync();
      inFlightSyncRef.current = { token, promise };
      return promise;
    },
    [getFreshIdToken, handleInvalidSession]
  );

  const authFetch = useCallback(
    async (
      input: RequestInfo | URL,
      init?: RequestInit,
      options?: AuthFetchExtraOptions
    ): Promise<Response> => {
      const token = activeTokenRef.current ?? (await getFreshIdToken(false));
      if (!token) {
        return new Response(
          JSON.stringify({
            error: 'UNAUTHORIZED',
            message: 'Sessão não autenticada. Faça login para continuar.',
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return authenticatedFetch(input, init, {
        token,
        refreshToken: () => getFreshIdToken(true),
        onSessionInvalid: handleInvalidSession,
        allowNonIdempotentRetry: options?.allowNonIdempotentRetry,
      });
    },
    [getFreshIdToken, handleInvalidSession]
  );

  useEffect(() => {
    let active = true;

    // Trata retorno de autenticação por redirecionamento (Capacitor / WebView mobile).
    if (isNativeCapacitorRuntime()) {
      getRedirectResult(auth).catch((err) => {
        if (!active) return;
        console.error('Redirect sign-in result error:', err);
        setAuthError(
          err instanceof Error ? err.message : 'Falha ao concluir autenticação móvel com o Google.'
        );
      });
    }

    const unsubscribe = onIdTokenChanged(auth, async (user) => {
      if (!active) return;

      const previousUid = activeUserRef.current?.uid ?? null;
      activeUserRef.current = user;
      setFirebaseUser(user);

      if (user) {
        try {
          const token = await user.getIdToken();
          if (!active || activeUserRef.current?.uid !== user.uid) return;
          activeTokenRef.current = token;
          setIdToken(token);

          const shouldSync =
            previousUid !== user.uid || syncedUidRef.current !== user.uid;
          if (shouldSync) {
            await syncProfileWithBackend(token, user.uid);
          }
        } catch (err) {
          if (!active) return;
          console.error('Failed to get ID token:', err);
          setAuthError('Não foi possível obter o token de autenticação.');
        }
      } else {
        clearSessionState();
      }

      if (active) {
        setLoading(false);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [clearSessionState, syncProfileWithBackend]);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    try {
      if (isNativeCapacitorRuntime()) {
        await signInWithRedirect(auth, googleAuthProvider);
        return;
      }

      const cred = await signInWithPopup(auth, googleAuthProvider);
      activeUserRef.current = cred.user;
      const token = await cred.user.getIdToken();
      activeTokenRef.current = token;
      setIdToken(token);
      await syncProfileWithBackend(token, cred.user.uid);
    } catch (err) {
      console.error('Sign-in failed:', err);
      setAuthError(
        err instanceof Error ? err.message : 'Falha ao autenticar com o Google.'
      );
    }
  }, [syncProfileWithBackend]);

  const logout = useCallback(async () => {
    setAuthError(null);
    await signOut(auth);
    clearSessionState();
  }, [clearSessionState]);

  const refreshProfile = useCallback(async () => {
    const currentUser = activeUserRef.current ?? firebaseUser;
    if (!currentUser) return;
    const token = await getFreshIdToken(true);
    if (!token) return;
    await syncProfileWithBackend(token, currentUser.uid);
  }, [firebaseUser, getFreshIdToken, syncProfileWithBackend]);

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        profile,
        activity,
        idToken,
        loading,
        authError,
        signInWithGoogle,
        logout,
        refreshProfile,
        getFreshIdToken,
        authFetch,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth deve ser utilizado dentro de AuthProvider.');
  }
  return ctx;
}

