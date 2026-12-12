import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { fetchMeApi, logoutAllApi, logoutApi } from '../api/auth';
import {
  clearToken,
  getToken,
  setToken as persistToken,
  setTokenUpdatedHandler,
  setUnauthorizedHandler,
} from '../api/client';
import type { UserProfile } from '../types/workbench';

interface AuthContextValue {
  token: string | null;
  user: UserProfile | null;
  initializing: boolean;
  completeAuth: (token: string, user?: UserProfile | null) => void;
  updateUser: (nextUser: UserProfile) => void;
  logout: () => void;
  signOut: () => Promise<void>;
  signOutAll: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setTokenState] = useState<string | null>(() => getToken());
  const [user, setUser] = useState<UserProfile | null>(null);
  const [initializing, setInitializing] = useState<boolean>(() => Boolean(getToken()));

  const logout = useCallback(() => {
    clearToken();
    setTokenState(null);
    setUser(null);
  }, []);

  const signOut = useCallback(async () => {
    try {
      await logoutApi();
    } catch {
      // Clear local session even if server token already expired
    } finally {
      logout();
    }
  }, [logout]);

  const signOutAll = useCallback(async () => {
    await logoutAllApi();
    logout();
  }, [logout]);

  const completeAuth = useCallback((nextToken: string, nextUser?: UserProfile | null) => {
    persistToken(nextToken);
    setTokenState(nextToken);
    if (nextUser) {
      setUser(nextUser);
    }
  }, []);

  const updateUser = useCallback((nextUser: UserProfile) => {
    setUser(nextUser);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setTokenState(null);
      setUser(null);
    });
    setTokenUpdatedHandler((nextToken) => {
      setTokenState(nextToken);
    });
    return () => {
      setUnauthorizedHandler(null);
      setTokenUpdatedHandler(null);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!token) {
      setInitializing(false);
      return;
    }
    if (user) {
      setInitializing(false);
      return;
    }

    setInitializing(true);
    fetchMeApi()
      .then((profile) => {
        if (!cancelled) {
          setUser(profile);
        }
      })
      .catch(() => {
        // 401 refresh failure is handled by setUnauthorizedHandler
      })
      .finally(() => {
        if (!cancelled) {
          setInitializing(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [token, user]);

  return (
    <AuthContext.Provider
      value={{ token, user, initializing, completeAuth, updateUser, logout, signOut, signOutAll }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth 必须在 AuthProvider 内使用');
  }
  return ctx;
}
