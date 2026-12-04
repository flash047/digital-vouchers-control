import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, ReactNode, useContext, useEffect } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { api, ApiError, SESSION_EXPIRED, User } from './api';
import { can, Permission } from './format';

type AuthState = { user: User | null; loading: boolean; refresh: () => Promise<unknown>; logout: () => Promise<void> };
const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const me = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await api<User>('auth/me');
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },
    staleTime: 60000,
    retry: false,
  });

  useEffect(() => {
    const expired = () => {
      client.setQueryData(['me'], null);
      client.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
    };
    window.addEventListener(SESSION_EXPIRED, expired);
    return () => window.removeEventListener(SESSION_EXPIRED, expired);
  }, [client]);

  const value: AuthState = {
    user: me.data ?? null,
    loading: me.isPending,
    refresh: () => me.refetch(),
    logout: async () => {
      await api('auth/logout', { method: 'POST' }).catch(() => undefined);
      // Ne pas vider tout le cache (client.clear()) : l'écran resterait attaché à l'ancienne requête « me »
      // et continuerait d'afficher l'utilisateur. On marque la session fermée, puis on retire le reste.
      await client.cancelQueries();
      client.setQueryData(['me'], null);
      client.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
    },
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const value = useContext(AuthContext);
  if (!value) throw new Error('AuthProvider manquant');
  return value;
}

export function useCan(permission: Permission) {
  return can(useAuth().user, permission);
}

export function RequireAuth({ children, permission }: { children: ReactNode; permission?: Permission }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div className="splash">Chargement…</div>;
  if (!user) return <Navigate to="/connexion" replace state={{ from: location.pathname + location.search }} />;
  if (user.mustChangePassword && location.pathname !== '/mot-de-passe') return <Navigate to="/mot-de-passe" replace />;
  if (permission && !can(user, permission)) {
    return <div className="page"><div className="empty"><h2>Accès refusé</h2><p>Votre rôle ne permet pas d’afficher cette page.</p></div></div>;
  }
  return <>{children}</>;
}
