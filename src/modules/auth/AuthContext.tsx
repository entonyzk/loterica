import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { auth, googleAuthProvider } from '../../lib/firebase';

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
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [idToken, setIdToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<UserProfileData | null>(null);
  const [activity, setActivity] = useState<ActivitySummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  const inFlightSyncRef = React.useRef<{ token: string; promise: Promise<void> } | null>(null);

  const syncProfileWithBackend = useCallback(async (token: string) => {
    const existing = inFlightSyncRef.current;
    if (existing && existing.token === token) {
      return existing.promise;
    }

    const runSync = async () => {
      const maxAttempts = 3;
      const transientStatuses = new Set([502, 503, 504]);

      try {
        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          const response = await fetch('/api/users/profile', {
            headers: {
              Authorization: `Bearer ${token}`,
            },
          });

          if (response.ok) {
            const data = await response.json();
            setProfile(data.profile ?? null);
            setActivity(data.activitySummary ?? null);
            setAuthError(null);
            return;
          }

          if (transientStatuses.has(response.status) && attempt < maxAttempts) {
            await new Promise((resolve) => setTimeout(resolve, attempt * 800));
            continue;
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
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      if (user) {
        try {
          const token = await user.getIdToken();
          setIdToken(token);
          await syncProfileWithBackend(token);
        } catch (err) {
          console.error('Failed to get ID token:', err);
          setAuthError('Não foi possível obter o token de autenticação.');
        }
      } else {
        setIdToken(null);
        setProfile(null);
        setActivity(null);
      }
      setLoading(false);
    });

    return () => unsubscribe();
  }, [syncProfileWithBackend]);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    try {
      const cred = await signInWithPopup(auth, googleAuthProvider);
      const token = await cred.user.getIdToken();
      setIdToken(token);
      await syncProfileWithBackend(token);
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
    setIdToken(null);
    setProfile(null);
    setActivity(null);
  }, []);

  const refreshProfile = useCallback(async () => {
    if (!firebaseUser) return;
    const token = await firebaseUser.getIdToken(true);
    setIdToken(token);
    await syncProfileWithBackend(token);
  }, [firebaseUser, syncProfileWithBackend]);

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
