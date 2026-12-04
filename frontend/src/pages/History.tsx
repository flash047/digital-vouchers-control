import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, CheckResult, Page, query, Store, Verification } from '../api';
import { useAuth } from '../auth';
import { currency, dateTime, resultLabel, resultTone, spacedReference } from '../format';
import { Empty, ErrorBox, Loading, PageHeader, Pagination, Tone, useDebounced } from '../ui';

/** Début / fin de journée (Abidjan = UTC) pour les filtres de date. */
const startOf = (day: string) => day ? `${day}T00:00:00.000Z` : undefined;
const endOf = (day: string) => day ? `${day}T23:59:59.999Z` : undefined;

export function HistoryPage() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const q = useDebounced(search);
  const filters = {
    from: params.get('from') ?? '', to: params.get('to') ?? '', storeId: params.get('storeId') ?? '', result: params.get('result') ?? '',
  };
  const page = Number(params.get('page') ?? 1);
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    if (key !== 'page') next.delete('page');
    setParams(next, { replace: true });
  };
  const scoped = !!user?.storeId && user.role !== 'ADMIN';
  const stores = useQuery({ queryKey: ['stores'], queryFn: () => api<Store[]>('stores'), enabled: !scoped });
  const search_ = { from: startOf(filters.from), to: endOf(filters.to), storeId: filters.storeId, result: filters.result, q };
  const list = useQuery({
    queryKey: ['verifications', 'list', search_, page],
    queryFn: () => api<Page<Verification>>(`verifications${query({ ...search_, page, pageSize: 50 })}`),
    placeholderData: keepPreviousData,
  });
  return <div className="page">
    <PageHeader title="Historique des vérifications" subtitle={scoped ? `Magasin ${user?.store?.name ?? ''}` : 'Tous les magasins'}
      actions={<a className="button secondary" href={`/api/verifications/export${query(search_)}`}>Exporter (CSV)</a>} />
    <section className="card flush">
      <div className="toolbar wrap pad">
        <input type="search" placeholder="Référence…" value={search} onChange={(event) => { setSearch(event.target.value); set('q', event.target.value); }} />
        <label className="inline-label">Du<input type="date" value={filters.from} onChange={(event) => set('from', event.target.value)} /></label>
        <label className="inline-label">au<input type="date" value={filters.to} onChange={(event) => set('to', event.target.value)} /></label>
        <select value={filters.result} onChange={(event) => set('result', event.target.value)} aria-label="Résultat">
          <option value="">Tous les résultats</option>
          {(Object.keys(resultLabel) as CheckResult[]).map((value) => <option key={value} value={value}>{resultLabel[value]}</option>)}
        </select>
        {stores.data && <select value={filters.storeId} onChange={(event) => set('storeId', event.target.value)} aria-label="Magasin">
          <option value="">Tous les magasins</option>
          {stores.data.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
        </select>}
      </div>
      <ErrorBox error={list.error} />
      {list.isPending ? <Loading /> : !list.data?.items.length ? <Empty title="Aucune vérification">Modifiez les filtres.</Empty> : <>
        <div className="scroll"><table>
          <thead><tr><th>Date</th><th>Magasin</th><th>Vérifié par</th><th>Référence</th><th>Résultat</th><th className="num">Montant</th></tr></thead>
          <tbody>{list.data.items.map((row) => <tr key={row.id}>
            <td className="nowrap">{dateTime(row.at)}</td>
            <td>{row.store?.name ?? 'Siège'}</td>
            <td>{row.user.fullName}</td>
            <td className="mono nowrap"><Link to={`/bons/${row.reference}`}>{spacedReference(row.reference)}</Link></td>
            <td><Tone tone={resultTone[row.result]}>{resultLabel[row.result]}</Tone></td>
            <td className="num">{currency(row.amount)}</td>
          </tr>)}</tbody>
        </table></div>
        <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={(value) => set('page', String(value))} />
      </>}
    </section>
  </div>;
}
