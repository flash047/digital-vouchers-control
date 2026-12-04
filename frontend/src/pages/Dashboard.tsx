import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, AstenCensus, CensusCounts, Dashboard } from '../api';
import { anomalyKindLabel, currency, dateTime, severityLabel, severityTone, spacedReference } from '../format';
import { Empty, ErrorBox, Loading, PageHeader, Stat, Tone } from '../ui';

const dayLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });

/** Vérifications des 14 derniers jours : barres empilées utilisables / refusés, graduations à gauche. */
function DailyChart({ data }: { data: Dashboard['daily'] }) {
  const max = Math.max(4, ...data.map((row) => row.total));
  const step = Math.ceil(max / 4);
  const top = step * 4;
  const ticks = [0, 1, 2, 3, 4].map((i) => i * step);
  return <div className="chart-frame" role="img" aria-label="Vérifications par jour sur 14 jours">
    <div className="chart-y">{ticks.map((tick) => <span key={tick} style={{ bottom: `${(tick / top) * 100}%` }}>{tick}</span>)}</div>
    <div className="chart-plot">
      {ticks.map((tick) => <div key={tick} className={tick ? 'chart-grid' : 'chart-grid chart-baseline'} style={{ bottom: `${(tick / top) * 100}%` }} />)}
      <div className="chart">{data.map((row) => <div key={row.day} className="bar-slot" title={`${dayLabel(row.day)} : ${row.total} vérification(s), ${row.valid} utilisable(s), ${row.refused} refusé(s)`}>
        <div className="bar-stack" style={{ height: `${(row.total / top) * 100}%` }}>
          <div className="bar bar-refused" style={{ flex: row.refused }} />
          <div className="bar" style={{ flex: Math.max(0, row.total - row.refused) }} />
        </div>
      </div>)}</div>
    </div>
    <div className="chart-x">{data.map((row, i) => <span key={row.day}>{i % 2 === 0 ? dayLabel(row.day) : ''}</span>)}</div>
    <ul className="viz-legend" style={{ gridColumn: 2 }}>
      <li><span className="viz-swatch" style={{ background: 'var(--brand)' }} />Utilisables</li>
      <li><span className="viz-swatch" style={{ background: 'var(--danger)' }} />Refusés</li>
    </ul>
  </div>;
}


/* ---------- Bons chez ASTEN (tout le parc) ---------- */

const censusStates: { key: Exclude<keyof CensusCounts, 'total'>; label: string; color: string }[] = [
  { key: 'valid', label: 'Utilisables', color: 'var(--success)' },
  { key: 'used', label: 'Utilisés', color: 'var(--brand)' },
  { key: 'expired', label: 'Expirés (non utilisés)', color: '#d39b1c' },
  { key: 'notYetValid', label: 'Pas encore utilisables', color: '#8a9ba0' },
  { key: 'deactivated', label: 'Désactivés', color: 'var(--danger)' },
];
const count = (n: number) => new Intl.NumberFormat('fr-FR').format(n);

function AstenCensusCard() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['dashboard', 'asten'], queryFn: () => api<AstenCensus>('dashboard/asten'), refetchInterval: 60000 });
  const refresh = useMutation({
    mutationFn: () => api<AstenCensus>('dashboard/asten?refresh=1'),
    onSuccess: (data) => client.setQueryData(['dashboard', 'asten'], data),
  });
  const data = query.data;
  const census = data?.census;
  return <section className="card">
    <div className="viz-head">
      <h2>Bons dans ASTEN</h2>
      <button className="ghost small" disabled={refresh.isPending} onClick={() => refresh.mutate()}>{refresh.isPending ? 'Lecture…' : 'Actualiser'}</button>
    </div>
    {query.isPending ? <Loading /> : <>
      <ErrorBox error={query.error ?? refresh.error} />
      {data?.error && <p className="alert">{data.error}{census ? ` — dernier comptage réussi affiché (${dateTime(census.at)}).` : ''}</p>}
      {census && (() => { const states = census.notYetUnknown ? censusStates.filter((s) => s.key !== 'notYetValid') : censusStates; return <>
        <p className="census-total"><strong>{count(census.total)}</strong> bons{data.types.length > 1 ? ` (types ${data.types.join(', ')})` : ''} chez ASTEN, tous magasins</p>
        {census.total > 0 && <div className="census-bar" role="img" aria-label={states.map((s) => `${s.label} : ${census[s.key]}`).join(', ')}>
          {states.filter((s) => census[s.key] > 0).map((s) => <span key={s.key} style={{ flex: census[s.key], background: s.color }} title={`${s.label} : ${count(census[s.key])}`} />)}
        </div>}
        <ul className="census-legend">
          {states.map((s) => <li key={s.key}>
            <span className="viz-swatch" style={{ background: s.color }} />
            <span>{s.label}</span>
            <strong>{count(census[s.key])}</strong>
            <span className="muted">{census.total ? `${Math.round((census[s.key] / census.total) * 1000) / 10} %` : '—'}</span>
          </li>)}
        </ul>
        <p className="muted small-text">Dont {count(data.redeemedInApp)} brûlé(s) dans Digital Vouchers Control · comptage ASTEN du {dateTime(census.at)}</p>
        {census.notYetUnknown && <p className="muted small-text">ASTEN ne permet pas de filtrer sur la date de disponibilité : les bons pas encore utilisables sont comptés parmi les utilisables.</p>}
      </>; })()}
    </>}
  </section>;
}
export function DashboardPage() {
  const dashboard = useQuery({ queryKey: ['dashboard'], queryFn: () => api<Dashboard>('dashboard'), refetchInterval: 30000 });
  if (dashboard.isPending) return <Loading />;
  if (dashboard.error) return <div className="page"><ErrorBox error={dashboard.error} /></div>;
  const data = dashboard.data;
  const today = Object.values(data.today).reduce((sum, n) => sum + (n ?? 0), 0);
  const refused = today - (data.today.VALID ?? 0) - (data.today.UNAVAILABLE ?? 0);
  return <div className="page">
    <PageHeader title="Tableau de bord" subtitle={data.scope ? `Magasin ${data.scope.storeName ?? ''}` : 'Tous les magasins'} />
    <div className="stats">
      <Stat label="Vérifications aujourd’hui" value={today} />
      <Stat label="Bons utilisables" value={data.today.VALID ?? 0} hint={currency(data.validAmountToday)} />
      <Stat label="Bons brûlés" value={data.redeemedToday.count} hint={currency(data.redeemedToday.amount)} />
      <Stat label="Bons refusés" value={refused} hint={`${data.today.USED ?? 0} déjà utilisé(s), ${data.today.UNKNOWN ?? 0} inconnu(s)`} tone={refused ? 'warning' : undefined} />
      <Stat label="Anomalies ouvertes" value={(data.anomalies.HIGH ?? 0) + (data.anomalies.MEDIUM ?? 0) + (data.anomalies.LOW ?? 0)}
        hint={`${data.anomalies.HIGH ?? 0} grave(s)`} tone={data.anomalies.HIGH ? 'danger' : undefined} />
    </div>
    <AstenCensusCard />
    <div className="grid-2">
      <section className="card">
        <h2>Vérifications sur 14 jours</h2>
        <DailyChart data={data.daily} />
      </section>
      <section className="card">
        <div className="viz-head"><h2>Anomalies à traiter</h2><Link to="/anomalies?status=OPEN">Tout voir</Link></div>
        {!data.recentAnomalies.length ? <Empty title="Aucune anomalie ouverte" /> : <ul className="list">
          {data.recentAnomalies.map((anomaly) => <li key={anomaly.id}>
            <span>
              <Tone tone={severityTone[anomaly.severity]}>{severityLabel[anomaly.severity]}</Tone>{' '}
              <Link to={`/anomalies?id=${anomaly.id}`}>{anomalyKindLabel[anomaly.kind]}</Link>
              <br /><span className="muted small-text">{anomaly.reference ? spacedReference(anomaly.reference) : ''}{anomaly.store ? ` · ${anomaly.store.name}` : ''}</span>
            </span>
            <span className="muted small-text">{dateTime(anomaly.lastSeenAt)}{anomaly.occurrences > 1 ? ` · ${anomaly.occurrences} fois` : ''}</span>
          </li>)}
        </ul>}
      </section>
    </div>
    {!data.scope && <section className="card flush">
      <h2>Activité des magasins aujourd’hui</h2>
      {!data.stores.length ? <Empty title="Aucune vérification aujourd’hui" /> : <table>
        <thead><tr><th>Magasin</th><th className="num">Vérifications</th><th className="num">Refusés</th></tr></thead>
        <tbody>{data.stores.map((store) => <tr key={store.storeId ?? 'siege'}>
          <td>{store.storeId ? <Link to={`/verifications?storeId=${store.storeId}`}>{store.name}</Link> : store.name}</td>
          <td className="num">{store.total}</td><td className="num">{store.refused}</td>
        </tr>)}</tbody>
      </table>}
    </section>}
    <section className="card">
      <h2>Liaison ASTEN</h2>
      {!data.sync ? <p className="muted">La surveillance n’a pas encore démarré.</p>
        : <p>{data.sync.stale ? <Tone tone="danger">Interrompue</Tone> : <Tone tone="success">Opérationnelle</Tone>}{' '}
          Dernière synchronisation réussie : {dateTime(data.sync.lastSuccessAt)}{data.sync.lastError && data.sync.stale ? ` · ${data.sync.lastError}` : ''}</p>}
    </section>
  </div>;
}
