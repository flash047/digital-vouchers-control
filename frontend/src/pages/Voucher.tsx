import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, VoucherSheet } from '../api';
import { anomalyKindLabel, currency, dateTime, redemptionLabel, redemptionTone, resultLabel, resultTone, severityLabel, severityTone, spacedReference } from '../format';
import { Empty, ErrorBox, formData, Loading, Modal, PageHeader, Tone, useToast } from '../ui';

const stateLabel: Record<string, string> = { active: 'Non utilisé', used: 'Utilisé', deactivated: 'Désactivé', missing: 'Introuvable chez ASTEN' };
const stateTone = { active: 'success', used: 'neutral', deactivated: 'danger', missing: 'danger' } as const;
const sourceLabel: Record<string, string> = { verification: 'Vérification', synchronisation: 'Synchronisation', controle: 'Contrôle', brulage: 'Bon brûlé' };

/** Fiche d'un bon (superviseurs) : état ASTEN, historique des états, vérifications dans tous les magasins, anomalies. */
export function VoucherPage() {
  const { reference = '' } = useParams();
  const client = useQueryClient();
  const toast = useToast();
  const [deactivating, setDeactivating] = useState(false);
  const sheet = useQuery({ queryKey: ['voucher', reference], queryFn: () => api<VoucherSheet>(`vouchers/${encodeURIComponent(reference)}`) });
  const update = (data: VoucherSheet) => client.setQueryData(['voucher', reference], data);
  const refresh = useMutation({
    mutationFn: () => api<VoucherSheet>(`vouchers/${encodeURIComponent(reference)}/refresh`, { method: 'POST' }),
    onSuccess: (data) => { update(data); toast('État relu chez ASTEN.'); void client.invalidateQueries({ queryKey: ['anomalies'] }); },
  });
  const deactivate = useMutation({
    mutationFn: (reason: string) => api<VoucherSheet>(`vouchers/${encodeURIComponent(reference)}/deactivate`, { body: { reason } }),
    onSuccess: (data) => { update(data); setDeactivating(false); toast('Bon désactivé chez ASTEN.'); },
  });
  if (sheet.isPending) return <Loading />;
  if (sheet.error) return <div className="page"><PageHeader title={`Bon ${spacedReference(reference)}`} /><ErrorBox error={sheet.error} /></div>;
  const { tracked, events, verifications, anomalies, redemptions, canDeactivate } = sheet.data;
  return <div className="page">
    <PageHeader title={<>Bon <span className="mono">{spacedReference(reference)}</span>{tracked && <Tone tone={stateTone[tracked.state]}>{stateLabel[tracked.state]}</Tone>}</>}
      subtitle={tracked ? `Suivi depuis le ${dateTime(tracked.firstCheckedAt)}` : undefined}
      actions={<>
        <button className="secondary" disabled={refresh.isPending} onClick={() => refresh.mutate()}>{refresh.isPending ? 'Lecture…' : 'Relire chez ASTEN'}</button>
        {canDeactivate && tracked?.state === 'active' && <button className="danger-outline" onClick={() => setDeactivating(true)}>Désactiver le bon</button>}
      </>} />
    <ErrorBox error={refresh.error} />
    {anomalies.some((a) => a.status === 'OPEN') && <p className="alert alert-strong">Ce bon a {anomalies.filter((a) => a.status === 'OPEN').length} anomalie(s) ouverte(s).</p>}
    <div className="grid-2">
      <section className="card">
        <h2>État chez ASTEN</h2>
        {!tracked ? <p className="muted">Aucun NP trouvé lors des vérifications.</p> : <dl className="facts">
          <dt>Montant</dt><dd>{currency(tracked.amount)}</dd>
          <dt>Fin de validité</dt><dd>{dateTime(tracked.expiresAt)}{tracked.initialExpiresAt && tracked.expiresAt !== tracked.initialExpiresAt ? ` (initialement ${dateTime(tracked.initialExpiresAt)})` : ''}</dd>
          <dt>Magasins autorisés</dt><dd>{tracked.availableShops?.length ? tracked.availableShops.join(', ') : 'Tous'}</dd>
          {tracked.firstUseAt && <><dt>Première utilisation</dt><dd>{dateTime(tracked.firstUseAt)}{tracked.firstUseShop ? ` · magasin ${tracked.firstUseShop}` : ''}</dd></>}
          {tracked.closureAt && tracked.state !== 'active' && <><dt>Clôture actuelle</dt><dd>{dateTime(tracked.closureAt)}{tracked.closureShop ? ` · ${tracked.closureShop}` : ''}</dd></>}
          {tracked.lastValidCheckAt && <><dt>Dernière vérification « utilisable »</dt><dd>{dateTime(tracked.lastValidCheckAt)} · {tracked.lastValidCheckStore ?? 'siège'}</dd></>}
          <dt>Dernière relecture</dt><dd>{dateTime(tracked.syncedAt && tracked.syncedAt > tracked.lastCheckedAt ? tracked.syncedAt : tracked.lastCheckedAt)}</dd>
        </dl>}
      </section>
      <section className="card">
        <h2>Historique des états ASTEN</h2>
        {!events.length ? <Empty title="Aucun état enregistré" /> : <ul className="list">
          {events.map((event) => <li key={event.id}>
            <span><Tone tone={stateTone[event.state as keyof typeof stateTone] ?? 'neutral'}>{stateLabel[event.state] ?? event.state}</Tone>
              {event.closureAt && <span className="small-text"> {dateTime(event.closureAt)}{event.closureShop ? ` · ${event.closureShop}` : ''}</span>}</span>
            <span className="muted small-text">{sourceLabel[event.source] ?? event.source} · {dateTime(event.observedAt)}</span>
          </li>)}
        </ul>}
      </section>
    </div>
    <section className="card flush">
      <h2>Anomalies</h2>
      {!anomalies.length ? <Empty title="Aucune anomalie" /> : <table>
        <thead><tr><th>Gravité</th><th>Anomalie</th><th>Magasin</th><th>Détectée</th><th>État</th></tr></thead>
        <tbody>{anomalies.map((anomaly) => <tr key={anomaly.id}>
          <td><Tone tone={severityTone[anomaly.severity]}>{severityLabel[anomaly.severity]}</Tone></td>
          <td><Link to={`/anomalies?id=${anomaly.id}&status=ALL`}>{anomalyKindLabel[anomaly.kind]}</Link><div className="muted small-text">{anomaly.detail}</div></td>
          <td>{anomaly.store?.name ?? '—'}</td>
          <td className="nowrap">{dateTime(anomaly.firstSeenAt)}</td>
          <td>{anomaly.status === 'OPEN' ? <Tone tone="danger">À traiter</Tone> : <Tone tone="neutral">Classée</Tone>}</td>
        </tr>)}</tbody>
      </table>}
    </section>
    <section className="card flush">
      <h2>Brûlages</h2>
      {!redemptions.length ? <Empty title="Bon jamais brûlé dans l’application" /> : <div className="scroll"><table>
        <thead><tr><th>Date</th><th>Magasin</th><th>Ticket</th><th>Par</th><th>Résultat</th><th>Détail</th></tr></thead>
        <tbody>{redemptions.map((row) => <tr key={row.id}>
          <td className="nowrap">{dateTime(row.closureAt ?? row.startedAt)}</td><td>{row.store.name} ({row.storeCode})</td><td className="mono">{row.ticketNumber ?? "—"}</td><td>{row.user.fullName}</td>
          <td><Tone tone={redemptionTone[row.status]}>{redemptionLabel[row.status]}</Tone></td>
          <td className="small-text">{row.message ?? ''}</td>
        </tr>)}</tbody>
      </table></div>}
    </section>
    <section className="card flush">
      <h2>Vérifications (tous magasins)</h2>
      {!verifications.length ? <Empty title="Aucune vérification" /> : <div className="scroll"><table>
        <thead><tr><th>Date</th><th>Magasin</th><th>Vérifié par</th><th>Résultat</th></tr></thead>
        <tbody>{verifications.map((row) => <tr key={row.id}>
          <td className="nowrap">{dateTime(row.at)}</td><td>{row.store?.name ?? 'Siège'}</td><td>{row.user.fullName}</td>
          <td><Tone tone={resultTone[row.result]}>{resultLabel[row.result]}</Tone></td>
        </tr>)}</tbody>
      </table></div>}
    </section>
    {deactivating && <Modal title="Désactiver le bon" onClose={() => setDeactivating(false)}>
      <form className="form" onSubmit={(event) => deactivate.mutate(formData(event).reason)}>
        <p className="alert">Le bon sera clôturé chez ASTEN et refusé partout, en caisse comme dans les magasins équipés. Action journalisée.</p>
        <ErrorBox error={deactivate.error} />
        <label>Motif<textarea name="reason" rows={3} required minLength={3} maxLength={500} autoFocus placeholder="Bon déclaré volé, fraude suspectée…" /></label>
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={() => setDeactivating(false)}>Annuler</button>
          <button className="danger" disabled={deactivate.isPending}>Désactiver</button>
        </div>
      </form>
    </Modal>}
  </div>;
}
