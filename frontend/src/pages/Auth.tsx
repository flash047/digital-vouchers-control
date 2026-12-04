import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { api, User } from '../api';
import { useAuth } from '../auth';
import { dateTime, roleLabel } from '../format';
import { Brand, ErrorBox, formData, PageHeader, useToast } from '../ui';

export function LoginPage() {
  const { user } = useAuth();
  const client = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? '/';
  const login = useMutation({
    mutationFn: (body: Record<string, string>) => api<User>('auth/login', { body }),
    onSuccess: (me) => {
      client.setQueryData(['me'], me);
      navigate(me.mustChangePassword ? '/mot-de-passe' : from, { replace: true });
    },
  });
  if (user) return <Navigate to={user.mustChangePassword ? '/mot-de-passe' : from} replace />;
  return <div className="auth-page">
    <form className="auth-card" onSubmit={(event) => login.mutate(formData(event))}>
      <Brand dark />
      <h1>Connexion</h1>
      <ErrorBox error={login.error} />
      <label>Adresse e-mail<input name="email" type="email" autoComplete="username" required autoFocus /></label>
      <label>Mot de passe<input name="password" type="password" autoComplete="current-password" required /></label>
      <button disabled={login.isPending}>{login.isPending ? 'Connexion…' : 'Se connecter'}</button>
      <p className="muted small-text">Mot de passe oublié ? Demandez une réinitialisation à votre administrateur.</p>
    </form>
  </div>;
}

function PasswordForm({ onDone }: { onDone: () => void }) {
  const [mismatch, setMismatch] = useState(false);
  const client = useQueryClient();
  const change = useMutation({
    mutationFn: (body: { currentPassword: string; newPassword: string }) => api<User>('auth/password', { body }),
    onSuccess: (me) => { client.setQueryData(['me'], me); onDone(); },
  });
  return <form className="form" onSubmit={(event) => {
    const data = formData(event);
    setMismatch(data.newPassword !== data.confirm);
    if (data.newPassword === data.confirm) change.mutate({ currentPassword: data.currentPassword, newPassword: data.newPassword });
  }}>
    <ErrorBox error={change.error ?? (mismatch ? new Error('Les deux nouveaux mots de passe ne correspondent pas.') : null)} />
    <label>Mot de passe actuel<input name="currentPassword" type="password" autoComplete="current-password" required /></label>
    <label>Nouveau mot de passe<input name="newPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} />
      <small className="muted">12 caractères minimum, avec au moins une lettre et un chiffre.</small></label>
    <label>Confirmation<input name="confirm" type="password" autoComplete="new-password" required minLength={12} maxLength={128} /></label>
    <button disabled={change.isPending}>Changer le mot de passe</button>
  </form>;
}

export function ForcedPasswordPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  if (!user) return <Navigate to="/connexion" replace />;
  if (!user.mustChangePassword) return <Navigate to="/" replace />;
  return <div className="auth-page">
    <div className="auth-card">
      <Brand dark />
      <h1>Choisissez votre mot de passe</h1>
      <p className="muted">Bonjour {user.fullName}, votre mot de passe temporaire doit être remplacé avant de continuer.</p>
      <PasswordForm onDone={() => { toast('Mot de passe modifié.'); navigate('/', { replace: true }); }} />
      <button className="ghost" onClick={() => void logout()}>Se déconnecter</button>
    </div>
  </div>;
}

export function AccountPage() {
  const { user } = useAuth();
  const toast = useToast();
  if (!user) return null;
  return <div className="page narrow">
    <PageHeader title="Mon compte" />
    <section className="card">
      <dl className="facts">
        <dt>Nom</dt><dd>{user.fullName}</dd>
        <dt>E-mail</dt><dd>{user.email}</dd>
        <dt>Rôle</dt><dd>{roleLabel[user.role]}</dd>
        <dt>Magasin</dt><dd>{user.store?.name ?? 'Tous les magasins'}</dd>
        <dt>Dernière connexion</dt><dd>{dateTime(user.lastLoginAt)}</dd>
      </dl>
    </section>
    <section className="card">
      <h2>Changer de mot de passe</h2>
      <p className="muted">Vos autres sessions ouvertes seront fermées.</p>
      <PasswordForm onDone={() => toast('Mot de passe modifié.')} />
    </section>
  </div>;
}
