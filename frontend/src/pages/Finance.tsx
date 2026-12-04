import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, FinanceSummary, Store } from '../api';
import { useAuth } from '../auth';
import { currency, dateTime, spacedReference } from '../format';
import { Empty, ErrorBox, Loading, PageHeader, Stat, Tone } from '../ui';

/* ---------- Période ---------- */

const iso = (date: Date) => date.toISOString().slice(0, 10);
const utcDay = (offset = 0) => { const now = new Date(); return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset)); };

type Preset = 'today' | 'week' | 'month' | 'lastMonth' | 'custom';
function presetRange(preset: Exclude<Preset, 'custom'>): { from: string; to: string } {
  const today = utcDay();
  if (preset === 'today') return { from: iso(today), to: iso(today) };
  if (preset === 'week') return { from: iso(utcDay(-6)), to: iso(today) };
  if (preset === 'month') return { from: iso(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))), to: iso(today) };
  const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
  const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0));
  return { from: iso(start), to: iso(end) };
}
const presets: [Exclude<Preset, 'custom'>, string][] = [['today', 'Aujourd’hui'], ['week', '7 derniers jours'], ['month', 'Ce mois-ci'], ['lastMonth', 'Mois précédent']];

const frDate = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
const dayLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });

/* ---------- Graphique : CA par jour ---------- */

/** Pas de graduation « rond » (1, 2 ou 5 × 10^n). */
function niceStep(raw: number) {
  const power = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
  return [1, 2, 5, 10].map((m) => m * power).find((step) => step >= raw) ?? 10 * power;
}
const compact = (amount: number) => amount >= 1000000 ? `${(amount / 1000000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} M` : amount >= 1000 ? `${Math.round(amount / 1000)} k` : String(amount);

function RevenueChart({ data }: { data: FinanceSummary['daily'] }) {
  const step = niceStep(Math.max(...data.map((row) => row.amount), 4000) / 4);
  const top = step * 4;
  const ticks = [0, 1, 2, 3, 4].map((i) => i * step);
  const every = Math.ceil(data.length / 10);
  return <div className="chart-frame" role="img" aria-label="Chiffre d’affaires en bons brûlés par jour">
    <div className="chart-y">{ticks.map((tick) => <span key={tick} style={{ bottom: `${(tick / top) * 100}%` }}>{compact(tick)}</span>)}</div>
    <div className="chart-plot">
      {ticks.map((tick) => <div key={tick} className={tick ? 'chart-grid' : 'chart-grid chart-baseline'} style={{ bottom: `${(tick / top) * 100}%` }} />)}
      <div className="chart">{data.map((row) => <div key={row.day} className="bar-slot" title={`${dayLabel(row.day)} : ${currency(row.amount)} (${row.count} bon${row.count > 1 ? 's' : ''})`}>
        <div className="bar-stack" style={{ height: `${(row.amount / top) * 100}%` }}><div className="bar" style={{ flex: 1 }} /></div>
      </div>)}</div>
    </div>
    <div className="chart-x">{data.map((row, i) => <span key={row.day}>{i % every === 0 ? dayLabel(row.day) : ''}</span>)}</div>
  </div>;
}

/* ---------- Page ---------- */

export function FinancePage() {
  const { user } = useAuth();
  const admin = user?.role === 'ADMIN';
  const [preset, setPreset] = useState<Preset>('month');
  const [range, setRange] = useState(presetRange('month'));
  const [storeId, setStoreId] = useState('');
  const stores = useQuery({ queryKey: ['stores'], queryFn: () => api<Store[]>('stores'), enabled: admin });
  const params = new URLSearchParams({ from: range.from, to: range.to, ...(admin && storeId ? { storeId } : {}) }).toString();
  const summary = useQuery({ queryKey: ['finance', params], queryFn: () => api<FinanceSummary>(`finance/summary?${params}`), enabled: !!range.from && !!range.to });

  const choose = (value: Preset) => {
    setPreset(value);
    if (value !== 'custom') setRange(presetRange(value));
  };
  const data = summary.data;
  const groups = data ? (data.scope ? data.byUser : data.byStore) : [];

  return <div className="page">
    <PageHeader title="Tableau de bord financier"
      subtitle={data ? `${data.scope ? `${data.scope.name} (code ${data.scope.code})` : 'Tous les magasins'} · du ${frDate(data.period.from)} au ${frDate(data.period.to)}` : 'Chiffre d’affaires réglé en bons d’achat brûlés'}
      actions={<a className="button" href={`/api/finance/report.pdf?${params}`} download>Télécharger le récapitulatif PDF</a>} />

    <section className="card period-bar">
      <div className="segmented" role="group" aria-label="Période">
        {presets.map(([value, label]) => <button key={value} type="button" className={preset === value ? 'active' : 'secondary'} onClick={() => choose(value)}>{label}</button>)}
        <button type="button" className={preset === 'custom' ? 'active' : 'secondary'} onClick={() => choose('custom')}>Autre période</button>
      </div>
      {preset === 'custom' && <div className="period-dates">
        <label>Du<input type="date" value={range.from} max={range.to} onChange={(event) => setRange({ ...range, from: event.target.value })} /></label>
        <label>au<input type="date" value={range.to} min={range.from} onChange={(event) => setRange({ ...range, to: event.target.value })} /></label>
      </div>}
      {admin && <label className="period-store">Magasin<select value={storeId} onChange={(event) => setStoreId(event.target.value)}>
        <option value="">Tous les magasins</option>
        {(stores.data ?? []).map((store) => <option key={store.id} value={store.id}>{store.name} ({store.code})</option>)}
      </select></label>}
    </section>

    <ErrorBox error={summary.error} />
    {summary.isPending ? <Loading /> : data && <>
      <div className="stats">
        <Stat label="Chiffre d’affaires en bons brûlés" value={currency(data.totals.amount)}
          hint={data.variation === null ? 'Aucun bon brûlé sur la période précédente' : `${data.variation > 0 ? '+' : ''}${data.variation.toLocaleString('fr-FR')} % par rapport à la période précédente (${currency(data.previous.amount)})`} />
        <Stat label="Bons brûlés" value={data.totals.count} hint={`Période précédente : ${data.previous.count}`} />
        <Stat label="Montant moyen d’un bon" value={currency(data.totals.average)} />
        <Stat label="Brûlages à confirmer" value={data.uncertain.length} hint="Non confirmés par ASTEN, hors chiffre d’affaires" tone={data.uncertain.length ? 'warning' : undefined} />
      </div>
      {data.otherUnits > 0 && <p className="muted small-text">{data.otherUnits} bon(s) brûlé(s) en pourcentage ou en points ne sont pas comptés dans le chiffre d’affaires.</p>}

      <div className="grid-2">
        <section className="card">
          <h2>Chiffre d’affaires par jour</h2>
          {data.totals.count ? <RevenueChart data={data.daily} /> : <Empty title="Aucun bon brûlé sur la période" />}
        </section>
        <section className="card flush">
          <h2>{data.scope ? 'Par hôtesse' : 'Par magasin'}</h2>
          {!groups.length ? <Empty title="Aucun bon brûlé" /> : <table>
            <thead><tr><th>{data.scope ? 'Hôtesse' : 'Magasin'}</th><th className="num">Bons</th><th className="num">Montant</th><th className="num">Part</th></tr></thead>
            <tbody>{groups.map((group) => <tr key={group.id}>
              <td>{group.name}</td><td className="num">{group.count}</td><td className="num">{currency(group.amount)}</td>
              <td className="num">{data.totals.amount ? `${Math.round((group.amount / data.totals.amount) * 100)} %` : '—'}</td>
            </tr>)}</tbody>
          </table>}
        </section>
      </div>

      {data.uncertain.length > 0 && <section className="card flush">
        <h2>Brûlages à confirmer</h2>
        <p className="alert">La clôture de ces bons chez ASTEN n’a pas été confirmée : ils ne sont pas comptés dans le chiffre d’affaires. Le superviseur est alerté.</p>
        <table>
          <thead><tr><th>Date</th><th>Ticket</th><th>Référence</th><th>Hôtesse</th><th className="num">Montant</th></tr></thead>
          <tbody>{data.uncertain.map((row) => <tr key={row.id}>
            <td className="nowrap">{dateTime(row.closureAt)}</td><td className="mono">{row.ticketNumber ?? "—"}</td><td className="mono">{spacedReference(row.reference)}</td><td>{row.userName}</td><td className="num">{currency(row.amount)}</td>
          </tr>)}</tbody>
        </table>
      </section>}

      <section className="card flush">
        <h2>Détail des bons brûlés {data.itemsTotal > data.items.length ? `(${data.items.length} derniers sur ${data.itemsTotal}, tous dans le PDF)` : `(${data.itemsTotal})`}</h2>
        {!data.items.length ? <Empty title="Aucun bon brûlé sur la période" /> : <div className="scroll"><table>
          <thead><tr><th>Date</th><th>Ticket</th><th>Référence</th>{!data.scope && <th>Magasin</th>}<th>Hôtesse</th><th className="num">Montant</th></tr></thead>
          <tbody>{data.items.map((row) => <tr key={row.id}>
            <td className="nowrap">{dateTime(row.closureAt)}</td><td className="mono">{row.ticketNumber ?? "—"}</td><td className="mono">{spacedReference(row.reference)}</td>
            {!data.scope && <td>{row.storeName}</td>}<td>{row.userName}</td>
            <td className="num">{(row.amountType ?? 0) === 0 ? currency(row.amount) : <Tone tone="neutral">{row.amount}{row.amountType === 1 ? ' %' : ' pts'}</Tone>}</td>
          </tr>)}</tbody>
          <tfoot><tr><th colSpan={data.scope ? 4 : 5}>Total</th><th className="num">{currency(data.totals.amount)}</th></tr></tfoot>
        </table></div>}
      </section>
    </>}
  </div>;
}
