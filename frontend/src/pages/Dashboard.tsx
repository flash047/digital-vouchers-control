import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, Dashboard } from '../api';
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
