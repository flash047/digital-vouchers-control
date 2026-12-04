import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, AuditEntry, Page, query, Role, Store, User } from '../api';
import { useAuth } from '../auth';
import { actionLabel, can, dateTime, roleLabel } from '../format';
import { Empty, ErrorBox, formData, Loading, Modal, PageHeader, Pagination, Tone, useDebounced, useToast } from '../ui';

type WithPassword = User & { temporaryPassword: string };

function TemporaryPassword({ user, onClose }: { user: WithPassword; onClose: () => void }) {
  return <Modal title="Mot de passe temporaire" onClose={onClose}>
    <p>Transmettez ce mot de passe à <strong>{user.fullName}</strong> par un canal sûr. Il ne sera plus affiché.</p>
    <p className="secret mono">{user.temporaryPassword}</p>
    <p className="muted">L’utilisateur devra le changer à sa première connexion.</p>
    <div className="modal-actions">
      <button className="secondary" onClick={() => void navigator.clipboard?.writeText(user.temporaryPassword)}>Copier</button>
      <button onClick={onClose}>J’ai transmis le mot de passe</button>
    </div>
  </Modal>;
}

function StoreSelect({ stores, defaultValue }: { stores: Store[]; defaultValue?: string | null }) {
  return <label>Magasin<select name="storeId" defaultValue={defaultValue ?? ''}>
    <option value="">Aucun (superviseur de tous les magasins)</option>
    {stores.filter((store) => store.active || store.id === defaultValue).map((store) => <option key={store.id} value={store.id}>{store.name}{store.code ? ` (${store.code})` : ''}</option>)}
  </select><small className="muted">Obligatoire pour une hôtesse. Un superviseur rattaché à un magasin ne voit que ce magasin.</small></label>;
}

export function UsersPage() {
  const { user: me } = useAuth();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);
  const [revealed, setRevealed] = useState<WithPassword | null>(null);
  const q = useDebounced(search);
  const client = useQueryClient();
  const toast = useToast();
  const stores = useQuery({ queryKey: ['stores'], queryFn: () => api<Store[]>('stores') });
  const list = useQuery({ queryKey: ['users', q, page], queryFn: () => api<Page<User>>(`users${query({ q, page })}`), placeholderData: keepPreviousData });
  const refresh = () => void client.invalidateQueries({ queryKey: ['users'] });
  const create = useMutation({
    mutationFn: (body: Record<string, string>) => api<WithPassword>('users', { body }),
    onSuccess: (user) => { setCreating(false); setRevealed(user); refresh(); },
  });
  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Partial<Pick<User, 'fullName' | 'role' | 'active' | 'storeId'>> }) => api<User>(`users/${id}`, { method: 'PATCH', body }),
    onSuccess: () => { setEditing(null); toast('Compte mis à jour.'); refresh(); },
  });
  const reset = useMutation({
    mutationFn: (id: string) => api<WithPassword>(`users/${id}/reset-password`, { body: {} }),
    onSuccess: (user) => { setEditing(null); setRevealed(user); refresh(); },
  });
  const unlock = useMutation({
    mutationFn: (id: string) => api<User>(`users/${id}/unlock`, { body: {} }),
    onSuccess: () => { toast('Compte déverrouillé.'); refresh(); },
  });
  return <div className="page">
    <PageHeader title="Comptes" subtitle="Hôtesses, superviseurs et administrateurs" actions={<button onClick={() => setCreating(true)}>Nouveau compte</button>} />
    <div className="toolbar"><input type="search" placeholder="Nom ou e-mail…" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} /></div>
    <ErrorBox error={list.error ?? unlock.error} />
    <section className="card flush">
      {list.isPending ? <Loading /> : !list.data?.items.length ? <Empty title="Aucun compte" /> : <>
        <div className="scroll"><table>
          <thead><tr><th>Nom</th><th>E-mail</th><th>Rôle</th><th>Magasin</th><th>État</th><th>Dernière connexion</th><th /></tr></thead>
          <tbody>{list.data.items.map((user) => {
            const locked = user.lockedUntil && new Date(user.lockedUntil) > new Date();
            return <tr key={user.id}>
              <td>{user.fullName}{user.id === me?.id && <span className="muted"> (vous)</span>}</td>
              <td>{user.email}</td><td>{roleLabel[user.role]}</td><td>{user.store?.name ?? <span className="muted">Tous</span>}</td>
              <td>{!user.active ? <Tone tone="neutral">Désactivé</Tone> : locked ? <Tone tone="danger">Verrouillé</Tone>
                : user.mustChangePassword ? <Tone tone="warning">Mot de passe à changer</Tone> : <Tone tone="success">Actif</Tone>}</td>
              <td>{dateTime(user.lastLoginAt)}</td>
              <td className="row-actions">
                {locked && <button className="secondary small" onClick={() => unlock.mutate(user.id)}>Déverrouiller</button>}
                <button className="secondary small" onClick={() => setEditing(user)}>Gérer</button>
                <Link className="button ghost small" to={`/journal?userId=${user.id}`}>Activité</Link>
              </td>
            </tr>;
          })}</tbody>
        </table></div>
        <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />
      </>}
    </section>
    {creating && <Modal title="Nouveau compte" onClose={() => setCreating(false)}>
      <form className="form" onSubmit={(event) => create.mutate(formData(event))}>
        <ErrorBox error={create.error} />
        <label>Nom complet *<input name="fullName" required minLength={2} maxLength={120} /></label>
        <label>Adresse e-mail *<input name="email" type="email" required maxLength={254} /></label>
        <label>Rôle *<select name="role" required defaultValue="HOSTESS">
          {(Object.keys(roleLabel) as Role[]).map((role) => <option key={role} value={role}>{roleLabel[role]}</option>)}
        </select></label>
        <StoreSelect stores={stores.data ?? []} />
        <RoleHelp />
        <button disabled={create.isPending}>Créer et générer un mot de passe temporaire</button>
      </form>
    </Modal>}
    {editing && <Modal title={`Gérer ${editing.fullName}`} onClose={() => setEditing(null)}>
      <form className="form" onSubmit={(event) => {
        const data = formData(event);
        update.mutate({ id: editing.id, body: { fullName: data.fullName, role: data.role as Role, active: data.active === 'on', storeId: data.storeId || null } });
      }}>
        <ErrorBox error={update.error ?? reset.error} />
        <label>Nom complet<input name="fullName" defaultValue={editing.fullName} required minLength={2} maxLength={120} /></label>
        <label>Rôle<select name="role" defaultValue={editing.role}>
          {(Object.keys(roleLabel) as Role[]).map((role) => <option key={role} value={role}>{roleLabel[role]}</option>)}
        </select></label>
        <StoreSelect stores={stores.data ?? []} defaultValue={editing.storeId} />
        <label className="checkbox"><input type="checkbox" name="active" defaultChecked={editing.active} /> Compte actif</label>
        <div className="modal-actions spread">
          <button type="button" className="danger-outline" disabled={reset.isPending} onClick={() => reset.mutate(editing.id)}>Réinitialiser le mot de passe</button>
          <button disabled={update.isPending}>Enregistrer</button>
        </div>
      </form>
    </Modal>}
    {revealed && <TemporaryPassword user={revealed} onClose={() => setRevealed(null)} />}
  </div>;
}

function RoleHelp() {
  return <ul className="muted small-text help-list">
    <li><strong>Hôtesse</strong> : vérifie les bons dans son magasin et les brûle (avec le numéro de ticket de caisse).</li>
    <li><strong>RAF</strong> : vérifie les bons de son magasin et consulte le tableau de bord financier (chiffre d’affaires des bons brûlés, récapitulatif PDF).</li>
    <li><strong>Superviseur</strong> : en plus, tableau de bord, historique des vérifications, fiche des bons et module des anomalies (classement, désactivation d’un bon suspect).</li>
    <li><strong>Administrateur</strong> : tous les droits, dont les magasins, les comptes et le journal d’activité.</li>
  </ul>;
}

export function StoresPage() {
  const client = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<Store | 'new' | null>(null);
  const stores = useQuery({ queryKey: ['stores'], queryFn: () => api<Store[]>('stores') });
  const done = (message: string) => { toast(message); setEditing(null); void client.invalidateQueries({ queryKey: ['stores'] }); };
  const save = useMutation({
    mutationFn: (body: Record<string, string>) => editing === 'new' || !editing
      ? api<Store>('stores', { body })
      : api<Store>(`stores/${editing.id}`, { method: 'PATCH', body }),
    onSuccess: () => done('Magasin enregistré.'),
  });
  const toggle = useMutation({
    mutationFn: (store: Store) => api<Store>(`stores/${store.id}/${store.active ? 'deactivate' : 'activate'}`, { method: 'POST' }),
    onSuccess: (store) => done(store.active ? 'Magasin activé.' : 'Magasin désactivé : ses hôtesses ne peuvent plus se connecter.'),
  });
  const current = editing && editing !== 'new' ? editing : null;
  return <div className="page">
    <PageHeader title="Magasins" subtitle="Magasins sans caisse ASTEN équipés de l’application" actions={<button onClick={() => setEditing('new')}>Nouveau magasin</button>} />
    <ErrorBox error={stores.error ?? toggle.error} />
    <section className="card flush">
      {stores.isPending ? <Loading /> : !stores.data?.length ? <Empty title="Aucun magasin">Créez les magasins avant les comptes des hôtesses.</Empty> : <table>
        <thead><tr><th>Magasin</th><th>Code ASTEN</th><th>Caisse</th><th>Ville</th><th className="num">Comptes</th><th>État</th><th /></tr></thead>
        <tbody>{stores.data.map((store) => <tr key={store.id}>
          <td>{store.name}</td><td className="mono">{store.code ?? <span className="muted">—</span>}</td>
          <td>{store.checkoutType === 'ASTEN' ? <Tone tone="neutral">Caisse ASTEN</Tone> : <Tone tone="info">Autre · brûlage appli</Tone>}</td><td>{store.city ?? '—'}</td>
          <td className="num">{store._count?.users ?? 0}</td>
          <td>{store.active ? <Tone tone="success">Actif</Tone> : <Tone tone="neutral">Désactivé</Tone>}</td>
          <td className="row-actions">
            <button className="secondary small" onClick={() => setEditing(store)}>Modifier</button>
            <button className="ghost small" disabled={toggle.isPending} onClick={() => toggle.mutate(store)}>{store.active ? 'Désactiver' : 'Activer'}</button>
            <Link className="button ghost small" to={`/verifications?storeId=${store.id}`}>Vérifications</Link>
          </td>
        </tr>)}</tbody>
      </table>}
    </section>
    {editing && <Modal title={current ? `Modifier ${current.name}` : 'Nouveau magasin'} onClose={() => setEditing(null)}>
      <form className="form" onSubmit={(event) => save.mutate(formData(event))}>
        <ErrorBox error={save.error} />
        <label>Nom *<input name="name" required minLength={2} maxLength={100} defaultValue={current?.name} /></label>
        <label>Code ASTEN (ID Cyrus)<input name="code" maxLength={20} defaultValue={current?.code ?? ''} pattern="[A-Za-z0-9_\-]{1,20}" />
          <small className="muted">Référence du magasin dans les « magasins autorisés » des bons. Laisser vide si le magasin n’a pas de code : les restrictions par magasin ne pourront pas être contrôlées.</small></label>
        <label>Type de caisse<select name="checkoutType" defaultValue={current?.checkoutType ?? 'OTHER'}>
          <option value="OTHER">Autre caisse : les bons se brûlent dans l’application</option>
          <option value="ASTEN">Caisse ASTEN : les bons se brûlent en caisse ASTEN</option>
        </select><small className="muted">Dans un magasin à caisse ASTEN, l’hôtesse vérifie les bons mais ne les brûle pas dans l’application : le bon est clôturé en l’encaissant sur la caisse ASTEN.</small></label>
        <label>Ville<input name="city" maxLength={80} defaultValue={current?.city ?? ''} /></label>
        <button disabled={save.isPending}>Enregistrer</button>
      </form>
    </Modal>}
  </div>;
}

type Filters = { userId: string; action: string; entityType: string; entityId: string; success: string; from: string; to: string };
const emptyFilters: Filters = { userId: '', action: '', entityType: '', entityId: '', success: '', from: '', to: '' };

export function AuditPage() {
  const initial = new URLSearchParams(window.location.search);
  const [filters, setFilters] = useState<Filters>({ ...emptyFilters, userId: initial.get('userId') ?? '', entityId: initial.get('entityId') ?? '' });
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const debounced = useDebounced(filters);
  const params = {
    ...debounced,
    from: debounced.from ? new Date(`${debounced.from}T00:00:00Z`).toISOString() : '',
    to: debounced.to ? new Date(`${debounced.to}T23:59:59Z`).toISOString() : '',
  };
  const list = useQuery({
    queryKey: ['audit', params, page],
    queryFn: () => api<Page<AuditEntry>>(`audit${query({ ...params, page, pageSize: 50 })}`),
    placeholderData: keepPreviousData,
    refetchInterval: 10000,
  });
  const actions = useQuery({ queryKey: ['audit-actions'], queryFn: () => api<string[]>('audit/actions') });
  const { user: me } = useAuth();
  const users = useQuery({ queryKey: ['users', 'all'], queryFn: () => api<Page<User>>('users?pageSize=200'), enabled: can(me, 'users.manage') });
  useEffect(() => { void api('audit/events', { body: { action: 'audit.view' } }).catch(() => undefined); }, []);
  const set = (key: keyof Filters) => (event: { target: { value: string } }) => { setFilters((f) => ({ ...f, [key]: event.target.value })); setPage(1); };
  return <div className="page">
    <PageHeader title="Journal d’activité" subtitle="Toutes les actions des utilisateurs, conservées en ajout seul"
      actions={<a className="button secondary" href={`/api/audit/export${query(params)}`}>Exporter (CSV)</a>} />
    <div className="toolbar wrap">
      {users.data && <select aria-label="Utilisateur" value={filters.userId} onChange={set('userId')}>
        <option value="">Tous les utilisateurs</option>
        {users.data.items.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
      </select>}
      <select aria-label="Action" value={filters.action} onChange={set('action')}>
        <option value="">Toutes les actions</option>
        {actions.data?.map((a) => <option key={a} value={a}>{actionLabel(a)}</option>)}
      </select>
      <select aria-label="Résultat" value={filters.success} onChange={set('success')}>
        <option value="">Succès et échecs</option><option value="true">Succès</option><option value="false">Échecs</option>
      </select>
      <label className="inline-label">Du<input type="date" value={filters.from} onChange={set('from')} /></label>
      <label className="inline-label">au<input type="date" value={filters.to} onChange={set('to')} /></label>
      <input placeholder="Identifiant d’élément" value={filters.entityId} onChange={set('entityId')} />
      <button className="ghost" onClick={() => { setFilters(emptyFilters); setPage(1); }}>Réinitialiser</button>
    </div>
    <ErrorBox error={list.error} />
    <section className="card flush">
      {list.isPending ? <Loading /> : !list.data?.items.length ? <Empty title="Aucune activité" /> : <>
        <div className="scroll"><table className="audit">
          <thead><tr><th>Date</th><th>Utilisateur</th><th>Action</th><th>Élément</th><th>Résultat</th><th>Adresse IP</th></tr></thead>
          <tbody>{list.data.items.map((entry) => <Fragment key={entry.id}>
            <tr className="clickable" onClick={() => setOpen(open === entry.id ? null : entry.id)}>
              <td className="nowrap">{dateTime(entry.at)}</td>
              <td>{entry.user?.fullName ?? entry.userEmail ?? '—'}{entry.user && <div className="muted small-text">{entry.userEmail}</div>}</td>
              <td>{actionLabel(entry.action)}</td>
              <td className="small-text">{entry.entityType ? <>{entry.entityType} <span className="mono">{entry.entityId?.slice(0, 18)}</span></> : '—'}</td>
              <td>{entry.success ? <Tone tone="success">Succès</Tone> : <Tone tone="danger">Échec{entry.statusCode ? ` ${entry.statusCode}` : ''}</Tone>}</td>
              <td className="mono small-text">{entry.ip ?? '—'}</td>
            </tr>
            {open === entry.id && <tr className="details-row"><td colSpan={6}>
              <dl className="facts compact">
                <dt>Requête</dt><dd className="mono">{entry.method} {entry.path} {entry.durationMs !== null ? `· ${entry.durationMs} ms` : ''}</dd>
                <dt>Navigateur</dt><dd className="small-text">{entry.userAgent ?? '—'}</dd>
                <dt>Détails</dt><dd><pre>{entry.details ? JSON.stringify(entry.details, null, 2) : '—'}</pre></dd>
              </dl>
            </td></tr>}
          </Fragment>)}</tbody>
        </table></div>
        <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />
      </>}
    </section>
  </div>;
}
