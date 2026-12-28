import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, type AuthUserView } from './api';

/**
 * Client-side auth state. The session lives in an httpOnly cookie set by the
 * server, so the browser never sees the token — it only mirrors "who am I"
 * via GET /api/auth/me. Same-origin fetch sends the cookie automatically.
 */

interface AuthState {
  user: AuthUserView | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<void>;
  register: (username: string, password:string, displayName?: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUserView | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const { user } = await api.me();
      setUser(user);
    } catch {
      setUser(null);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { user } = await api.me();
        if (!cancelled) setUser(user);
      } catch {
        if (!cancelled) setUser(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async (username: string, password: string) => {
    const { user } = await api.login(username, password);
    setUser(user);
  }, []);

  const register = useCallback(
    async (username: string, password: string, displayName?: string) => {
      const { user } = await api.register(username, password, displayName);
      setUser(user);
    },
    [],
  );

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      /* clear local state even if the request fails */
    }
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, loading, login, register, logout, refresh }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
}