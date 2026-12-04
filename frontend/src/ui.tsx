import { useQuery } from '@tanstack/react-query';
import { createContext, FormEvent, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { AnomalySummary, api } from './api';
import { useAuth } from './auth';
import { can, dateTime, roleLabel, Tone as ToneName } from './format';

/* ---------- Notifications ---------- */

type Toast = { id: number; tone: 'success' | 'danger' | 'info'; text: string };
const ToastContext = createContext<(text: string, tone?: Toast['tone']) => void>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(0);
  const notify = useCallback((text: string, tone: Toast['tone'] = 'success') => {
    const id = ++next.current;
    setToasts((list) => [...list, { id, tone, text }]);
    window.setTimeout(() => setToasts((list) => list.filter((toast) => toast.id !== id)), 5000);
  }, []);
  return <ToastContext.Provider value={notify}>
    {children}
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((toast) => <div key={toast.id} className={`toast toast-${toast.tone}`}>{toast.text}</div>)}
    </div>
  </ToastContext.Provider>;
}

export const useToast = () => useContext(ToastContext);

/* ---------- Mise en page ---------- */

export function Brand({ dark }: { dark?: boolean }) {
  return <div className={dark ? 'brand brand-dark' : 'brand'}>
    <img src="/favicon.svg" alt="" className="brand-logo" />
    <span>Digital Vouchers Control<small>PROSUMA — contrôle des bons</small></span>
  </div>;
}

export function useAnomalySummary(enabled: boolean) {
  return useQuery({ queryKey: ['anomalies', 'summary'], queryFn: () => api<AnomalySummary>('anomalies/summary'), enabled, refetchInterval: 30000 });
}

export function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const supervise = can(user, 'supervise');
  const finance = can(user, 'finance');
  const summary = useAnomalySummary(can(user, 'anomalies'));
  const links: { to: string; label: string; end?: boolean; count?: number; urgent?: boolean }[] = [
    { to: '/', label: 'Vérifier un bon', end: true },
    ...(supervise ? [
      { to: '/tableau-de-bord', label: 'Tableau de bord' },
      { to: '/anomalies', label: 'Anomalies', count: summary.data?.open ?? 0, urgent: (summary.data?.high ?? 0) > 0 },
      { to: '/verifications', label: 'Historique des vérifications' },
    ] : []),
    ...(finance ? [{ to: '/finances', label: 'Tableau de bord financier' }] : []),
    ...(can(user, 'stores.manage') ? [{ to: '/magasins', label: 'Magasins' }] : []),
    ...(can(user, 'users.manage') ? [{ to: '/utilisateurs', label: 'Comptes' }] : []),
    ...(can(user, 'users.manage') ? [{ to: '/import', label: 'Import' }] : []),
    ...(can(user, 'audit.read') ? [{ to: '/journal', label: 'Journal d’activité' }] : []),
    { to: '/compte', label: 'Mon compte' },
  ];
  const sync = summary.data?.sync;
  return <div className={supervise || finance ? 'shell' : 'shell shell-simple'}>
    <aside className={open ? 'sidebar open' : 'sidebar'}>
      <Brand />
      <nav onClick={() => setOpen(false)}>
        {links.map((link) => <NavLink key={link.to} to={link.to} end={link.end}>
          {link.label}
          {!!link.count && <span className={link.urgent ? 'nav-count' : 'nav-count nav-count-soft'} aria-label={`${link.count} anomalie(s) à traiter`}>{link.count}</span>}
        </NavLink>)}
      </nav>
      {user?.store && <div className="sidebar-foot">Magasin : <strong>{user.store.name}</strong></div>}
    </aside>
    <div className="content">
      <header className="topbar">
        <button className="ghost menu" aria-label="Menu" onClick={() => setOpen(!open)}>☰</button>
        {!supervise && !finance && <div className="topbar-brand"><img src="/favicon.svg" alt="" /><span>Digital Vouchers Control</span></div>}
        <div className="spacer" />
        {user && <div className="who">
          <NavLink to="/compte" className="who-name">{user.fullName}<small>{roleLabel[user.role]}{user.store ? ` · ${user.store.name}` : ''}</small></NavLink>
          <button className="ghost" onClick={async () => { await logout(); navigate('/connexion'); }}>Déconnexion</button>
        </div>}
      </header>
      {sync?.stale && <p className="alert alert-strong banner" role="alert">
        Liaison ASTEN interrompue depuis le {dateTime(sync.lastSuccessAt)} : la surveillance des bons est suspendue. {sync.lastError}
      </p>}
      {(summary.data?.high ?? 0) > 0 && <p className="alert alert-strong banner" role="alert">
        {summary.data!.high} anomalie{summary.data!.high > 1 ? 's' : ''} grave{summary.data!.high > 1 ? 's' : ''} à traiter. <Link to="/anomalies?status=OPEN&severity=HIGH">Voir les anomalies</Link>
      </p>}
      <main><Outlet /></main>
    </div>
  </div>;
}

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return <div className="page-header">
    <div><h1>{title}</h1>{subtitle && <p className="muted">{subtitle}</p>}</div>
    {actions && <div className="page-actions">{actions}</div>}
  </div>;
}

/* ---------- Éléments ---------- */

export function Tone({ tone, children }: { tone: ToneName; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  return <p className="alert" role="alert">{error instanceof Error ? error.message : 'Une erreur est survenue.'}</p>;
}

export function Loading() {
  return <div className="loading" aria-busy="true">Chargement…</div>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><h3>{title}</h3>{children && <p>{children}</p>}</div>;
}

export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return <div className="pagination">
    <span className="muted">{total} résultat{total > 1 ? 's' : ''}</span>
    <div>
      <button className="secondary small" disabled={page <= 1} onClick={() => onPage(page - 1)}>Précédent</button>
      <span>Page {page} / {pages}</span>
      <button className="secondary small" disabled={page >= pages} onClick={() => onPage(page + 1)}>Suivant</button>
    </div>
  </div>;
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
      <div className="modal-head"><h2>{title}</h2><button className="ghost" aria-label="Fermer" onClick={onClose}>✕</button></div>
      {children}
    </div>
  </div>;
}

export function useDebounced<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

export function formData(event: FormEvent<HTMLFormElement>): Record<string, string> {
  event.preventDefault();
  return Object.fromEntries([...new FormData(event.currentTarget)].map(([key, value]) => [key, String(value)]));
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: ToneName }) {
  return <div className={tone ? `stat stat-${tone}` : 'stat'}>
    <span className="stat-label">{label}</span><strong className="stat-value">{value}</strong>{hint && <span className="muted small-text">{hint}</span>}
  </div>;
}
