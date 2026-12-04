import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertNotification, Anomaly, AnomalyKind, api, Page, query, Severity, Store } from '../api';
import { useAuth } from '../auth';
import { anomalyAdvice, anomalyKindLabel, dateTime, severityLabel, severityTone, spacedReference } from '../format';
import { Empty, ErrorBox, formData, Loading, Modal, PageHeader, Pagination, Tone, useAnomalySummary, useDebounced, useToast } from '../ui';

function describeState(value: Record<string, unknown> | null): string {
  if (!value) return '—';
  const at = typeof value.at === 'string' ? dateTime(value.at) : null;
  const shop = typeof value.shop === 'string' && value.shop ? ` · ${value.shop}` : '';
  switch (value.state) {
    case 'used': return `Utilisé le ${at ?? '—'}${shop}`;
    case 'deactivated': return `Désactivé le ${at ?? '—'}`;
    case 'active': return 'Ouvert : utilisable en caisse';
    case 'missing': return 'Introuvable chez ASTEN';
    case 'expiry': return at ? `Fin de validité le ${at}` : 'Aucune date de fin';
    case 'checked': return `Vérifié utilisable le ${at ?? '—'}${shop}`;
    case 'presented': return `Présenté le ${at ?? '—'}${shop}`;
    default: return JSON.stringify(value);
  }
}

/** Fiche d'une anomalie : constat, conduite à tenir, actions (classer, désactiver le bon, reclôturer). */
function AnomalyDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const client = useQueryClient();
  const toast = useToast();
  const [action, setAction] = useState<'resolve' | 'deactivate' | null>(null);
  const anomaly = useQuery({ queryKey: ['anomalies', 'one', id], queryFn: () => api<Anomaly>(`anomalies/${id}`) });
  const done = (message: string) => {
    toast(message);
    setAction(null);
    void client.invalidateQueries({ queryKey: ['anomalies'] });
    void client.invalidateQueries({ queryKey: ['dashboard'] });
  };
  const resolve = useMutation({
    mutationFn: (resolution: string) => api(`anomalies/${id}/${action === 'deactivate' ? 'deactivate' : 'resolve'}`, { body: { resolution } }),
    onSuccess: () => done(action === 'deactivate' ? 'Bon désactivé chez ASTEN, anomalie classée.' : 'Anomalie classée.'),
  });
  const reclose = useMutation({ mutationFn: () => api(`anomalies/${id}/reclose`, { method: 'POST' }), onSuccess: () => done('Bon reclôturé chez ASTEN, anomalie classée.') });
  const a = anomaly.data;
  return <Modal title="Anomalie" onClose={onClose}>
    {anomaly.isPending ? <Loading /> : anomaly.error ? <ErrorBox error={anomaly.error} /> : a && <div className="form">
      <p><Tone tone={severityTone[a.severity]}>{severityLabel[a.severity]}</Tone>{' '}<strong>{anomalyKindLabel[a.kind]}</strong>{' '}
        {a.status === 'OPEN' ? <Tone tone="danger">À traiter</Tone> : <Tone tone="neutral">Classée</Tone>}</p>
      <p>{a.detail}</p>
      <dl className="facts compact">
        {a.reference && <><dt>Bon</dt><dd className="mono"><Link to={`/bons/${a.reference}`} onClick={onClose}>{spacedReference(a.reference)}</Link></dd></>}
        {a.store && <><dt>Magasin</dt><dd>{a.store.name}</dd></>}
        {a.expected && <><dt>Attendu</dt><dd>{describeState(a.expected)}</dd></>}
        {a.observed && <><dt>Constaté</dt><dd>{describeState(a.observed)}</dd></>}
        {typeof a.context?.userName === 'string' && <><dt>Vérifié par</dt><dd>{a.context.userName}</dd></>}
        <dt>Détectée</dt><dd>{dateTime(a.firstSeenAt)}{a.occurrences > 1 ? ` · ${a.occurrences} constats, dernier le ${dateTime(a.lastSeenAt)}` : ''}</dd>
        {a.status === 'RESOLVED' && <><dt>Classée</dt><dd>{dateTime(a.resolvedAt)} par {a.resolvedBy?.fullName ?? '—'} : {a.resolution}</dd></>}
      </dl>
      {a.status === 'OPEN' && <p className="info-box"><strong>Conduite à tenir : </strong>{anomalyAdvice[a.kind]}</p>}
      <ErrorBox error={resolve.error ?? reclose.error} />
      {a.status === 'OPEN' && !action && <div className="modal-actions spread">
        <div className="inline">
          {a.kind === 'USED_NP_REOPENED' && <button className="danger-outline" disabled={reclose.isPending} onClick={() => reclose.mutate()}>Reclôturer chez ASTEN</button>}
          {a.reference && a.kind !== 'USED_NP_REOPENED' && a.kind !== 'REUSE_ATTEMPT' && a.kind !== 'BLOCKED_PRESENTED' && <button className="danger-outline" onClick={() => setAction('deactivate')}>Désactiver le bon</button>}
        </div>
        <button onClick={() => setAction('resolve')}>Classer</button>
      </div>}
      {action && <form className="form" onSubmit={(event) => resolve.mutate(formData(event).resolution)}>
        {action === 'deactivate' && <p className="alert">Le bon sera refusé partout, en caisse ASTEN comme dans les magasins équipés. Action journalisée.</p>}
        <label>{action === 'deactivate' ? 'Motif de la désactivation' : 'Constats et mesures prises'}
          <textarea name="resolution" rows={3} required minLength={3} maxLength={500} autoFocus /></label>
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={() => setAction(null)}>Annuler</button>
          <button className={action === 'deactivate' ? 'danger' : ''} disabled={resolve.isPending}>{action === 'deactivate' ? 'Désactiver et classer' : 'Classer l’anomalie'}</button>
        </div>
      </form>}
    </div>}
  </Modal>;
}

function Notifications() {
  const rows = useQuery({ queryKey: ['anomalies', 'notifications'], queryFn: () => api<AlertNotification[]>('anomalies/notifications') });
  const label = { PENDING: 'En attente', SENT: 'Envoyée', FAILED: 'Échec', SKIPPED: 'Non envoyée' } as const;
  const tone = { PENDING: 'info', SENT: 'success', FAILED: 'danger', SKIPPED: 'neutral' } as const;
  if (rows.isPending) return <Loading />;
  if (!rows.data?.length) return <Empty title="Aucune alerte envoyée" />;
  return <table>
    <thead><tr><th>Date</th><th>Canal</th><th>Objet</th><th>État</th></tr></thead>
    <tbody>{rows.data.map((row) => <tr key={row.id}>
      <td className="nowrap">{dateTime(row.createdAt)}</td><td>{row.channel === 'none' ? '—' : row.channel}</td><td>{row.subject}</td>
      <td><Tone tone={tone[row.status]}>{label[row.status]}</Tone>{row.lastError && <div className="muted small-text">{row.lastError}</div>}</td>
    </tr>)}</tbody>
  </table>;
}

export function AnomaliesPage() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [showAlerts, setShowAlerts] = useState(false);
  const q = useDebounced(search);
  const status = params.get('status') ?? 'OPEN';
  const severity = params.get('severity') ?? '';
  const kind = params.get('kind') ?? '';
  const storeId = params.get('storeId') ?? '';
  const page = Number(params.get('page') ?? 1);
  const selected = params.get('id');
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    if (key !== 'page' && key !== 'id') next.delete('page');
    setParams(next, { replace: true });
  };
  const summary = useAnomalySummary(true);
  const stores = useQuery({ queryKey: ['stores'], queryFn: () => api<Store[]>('stores'), enabled: !user?.storeId || user.role === 'ADMIN' });
  const list = useQuery({
    queryKey: ['anomalies', 'list', status, severity, kind, storeId, q, page],
    queryFn: () => api<Page<Anomaly>>(`anomalies${query({ status: status === 'ALL' ? undefined : status, severity, kind, storeId, q, page, pageSize: 25 })}`),
    placeholderData: keepPreviousData,
    refetchInterval: 30000,
  });
  return <div className="page">
    <PageHeader title="Anomalies" subtitle="Bons suspects détectés à la vérification et par la surveillance ASTEN : à examiner, puis classer ou traiter."
      actions={<button className="secondary" onClick={() => setShowAlerts(!showAlerts)}>{showAlerts ? 'Masquer les alertes envoyées' : 'Alertes envoyées'}</button>} />
    {summary.data && <div className="stats">
      {(['HIGH', 'MEDIUM', 'LOW'] as Severity[]).map((level) => <button key={level} className={`stat stat-button${severity === level ? ' active' : ''}`} onClick={() => set('severity', severity === level ? '' : level)}>
        <span className="stat-label">{severityLabel[level]}</span><strong className="stat-value">{summary.data.bySeverity[level]}</strong><span className="muted small-text">ouverte(s)</span>
      </button>)}
    </div>}
    {showAlerts && <section className="card flush"><h2>Alertes envoyées (e-mail, webhook)</h2><Notifications /></section>}
    <section className="card flush">
      <div className="toolbar wrap pad">
        <input type="search" placeholder="Référence du bon…" value={search} onChange={(event) => { setSearch(event.target.value); set('q', event.target.value); }} />
        <select value={status} onChange={(event) => set('status', event.target.value)} aria-label="État">
          <option value="OPEN">À traiter</option><option value="RESOLVED">Classées</option><option value="ALL">Toutes</option>
        </select>
        <select value={kind} onChange={(event) => set('kind', event.target.value)} aria-label="Type">
          <option value="">Tous les types</option>
          {(Object.keys(anomalyKindLabel) as AnomalyKind[]).map((value) => <option key={value} value={value}>{anomalyKindLabel[value]}</option>)}
        </select>
        {stores.data && <select value={storeId} onChange={(event) => set('storeId', event.target.value)} aria-label="Magasin">
          <option value="">Tous les magasins</option>
          {stores.data.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
        </select>}
      </div>
      <ErrorBox error={list.error} />
      {list.isPending ? <Loading /> : !list.data?.items.length ? <Empty title="Aucune anomalie">Rien à signaler avec ces filtres.</Empty> : <>
        <div className="scroll"><table>
          <thead><tr><th>Gravité</th><th>Anomalie</th><th>Bon</th><th>Magasin</th><th>Dernier constat</th><th>État</th></tr></thead>
          <tbody>{list.data.items.map((anomaly) => <tr key={anomaly.id} className="clickable" onClick={() => set('id', anomaly.id)}>
            <td><Tone tone={severityTone[anomaly.severity]}>{severityLabel[anomaly.severity]}</Tone></td>
            <td><strong>{anomalyKindLabel[anomaly.kind]}</strong><div className="muted small-text clamp">{anomaly.detail}</div></td>
            <td className="mono nowrap">{anomaly.reference ? spacedReference(anomaly.reference) : '—'}</td>
            <td>{anomaly.store?.name ?? '—'}</td>
            <td className="nowrap">{dateTime(anomaly.lastSeenAt)}{anomaly.occurrences > 1 && <div className="muted small-text">{anomaly.occurrences} constats</div>}</td>
            <td>{anomaly.status === 'OPEN' ? <Tone tone="danger">À traiter</Tone> : <Tone tone="neutral">Classée</Tone>}</td>
          </tr>)}</tbody>
        </table></div>
        <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={(value) => set('page', String(value))} />
      </>}
    </section>
    {selected && <AnomalyDetail id={selected} onClose={() => set('id', '')} />}
  </div>;
}
