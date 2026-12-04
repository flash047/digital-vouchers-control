import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, RedeemResponse, Verification, VerificationResponse } from '../api';
import { useAuth } from '../auth';
import { can, currency, dateTime, resultHeadline, resultLabel, resultTone, spacedReference, time } from '../format';
import { Empty, ErrorBox, Tone } from '../ui';

/* ---------- Lecture du code-barres par la caméra (navigateurs qui proposent BarcodeDetector) ---------- */

type Detector = { detect: (source: HTMLVideoElement) => Promise<{ rawValue: string }[]> };
type DetectorClass = new (options: { formats: string[] }) => Detector;
const BarcodeDetectorClass = (globalThis as unknown as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
export const cameraScanAvailable = !!BarcodeDetectorClass && !!navigator.mediaDevices?.getUserMedia;

function CameraScanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    const detector = new BarcodeDetectorClass!({ formats: ['code_128', 'ean_13', 'qr_code', 'code_39', 'itf', 'data_matrix'] });
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        if (stopped || !video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        const scan = async () => {
          if (stopped || !video.current) return;
          const codes = await detector.detect(video.current).catch(() => []);
          if (codes[0]?.rawValue) {
            onCode(codes[0].rawValue);
            return;
          }
          timer = window.setTimeout(scan, 250);
        };
        void scan();
      } catch {
        setError('Caméra inaccessible : autorisez son utilisation dans le navigateur, ou saisissez la référence.');
      }
    })();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [onCode]);
  return <div className="scanner">
    {error ? <p className="alert">{error}</p> : <video ref={video} muted playsInline aria-label="Image de la caméra" />}
    <button type="button" className="secondary" onClick={onClose}>Fermer la caméra</button>
  </div>;
}

/* ---------- Verdict et brûlage ---------- */

const amountText = (amount: number, amountType: number) => amountType === 0 ? currency(amount) : `${amount}${amountType === 1 ? ' %' : ' points'}`;

type RedeemState = { pending: boolean; error: unknown; done: RedeemResponse | null; run: (ticketNumber: string) => void };

/** Même règle que le serveur : 1 à 40 caractères, chiffres, lettres, espace, - / . */
const ticketPattern = /^[A-Za-z0-9][A-Za-z0-9 ./-]{0,39}$/;

function RedeemBox({ verdict, redeem }: { verdict: VerificationResponse; redeem: RedeemState }) {
  const [confirming, setConfirming] = useState(false);
  const [ticket, setTicket] = useState('');
  const ticketInput = useRef<HTMLInputElement>(null);
  useEffect(() => { if (confirming) ticketInput.current?.focus(); }, [confirming]);
  if (verdict.result === 'VALID' && verdict.checkout === 'ASTEN' && !redeem.done) {
    return <div className="redeem redeem-asten">
      <p><strong>Encaissez ce bon sur la caisse ASTEN.</strong> Votre magasin est équipé d’une caisse ASTEN : c’est elle qui brûle le bon, pas cette application.</p>
    </div>;
  }
  if (!verdict.redeemable || redeem.done) return null;
  const np = verdict.np!;
  if (!confirming) {
    return <div className="redeem">
      <button type="button" className="redeem-button" onClick={() => setConfirming(true)}>Brûler le bon</button>
      <p className="muted small-text">À faire au moment d’accepter le bon, avec le numéro du ticket de caisse : il sera clôturé chez ASTEN et refusé dans tous les autres magasins.</p>
    </div>;
  }
  const value = ticket.trim().replace(/\s+/g, ' ');
  const valid = ticketPattern.test(value);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (valid && !redeem.pending) redeem.run(value);
  };
  return <form className="redeem redeem-confirm" role="alertdialog" aria-labelledby="redeem-title" onSubmit={submit}>
    <p id="redeem-title"><strong>Brûler ce bon de {amountText(np.amount, np.amountType)} pour {verdict.store ?? 'votre magasin'} ?</strong></p>
    <label className="ticket-field">N° du ticket de caisse *
      <input ref={ticketInput} value={ticket} onChange={(event) => setTicket(event.target.value)} required maxLength={40} autoComplete="off"
        inputMode="text" placeholder="Numéro imprimé sur le ticket" aria-invalid={!!ticket && !valid} aria-describedby="ticket-help" />
    </label>
    <p id="ticket-help" className="small-text muted">{ticket && !valid ? 'Numéro invalide : chiffres, lettres, espace, tiret, barre ou point (40 caractères au plus).' : 'Obligatoire : le bon est rattaché à ce ticket dans les rapports.'}</p>
    <p className="small-text">Le bon sera clôturé chez ASTEN au nom de votre magasin. Ce geste est définitif.</p>
    {verdict.caution && <p className="small-text"><strong>Votre superviseur doit avoir donné son accord</strong> (bon déjà vérifié dans un autre magasin).</p>}
    <ErrorBox error={redeem.error} />
    <div className="actions">
      <button className="redeem-button" disabled={redeem.pending || !valid}>{redeem.pending ? 'Brûlage en cours…' : 'Oui, brûler le bon'}</button>
      <button type="button" className="secondary" disabled={redeem.pending} onClick={() => setConfirming(false)}>Annuler</button>
    </div>
  </form>;
}

function RedeemedCard({ done }: { done: RedeemResponse }) {
  return <section className="verdict verdict-success" aria-live="assertive">
    <div className="verdict-head">
      <span className="verdict-icon" aria-hidden="true">✓</span>
      <div>
        <h2>Bon brûlé : vous pouvez l’accepter</h2>
        <p className="mono">{spacedReference(done.reference)}</p>
      </div>
      <strong className="verdict-amount">{amountText(done.amount, done.amountType)}</strong>
    </div>
    <p className="verdict-message">Ticket n° <strong>{done.ticketNumber}</strong>. Clôturé chez ASTEN le {dateTime(done.redeemedAt)} au nom de {done.store ?? "votre magasin"} (code {done.storeCode}). Il sera refusé dans tous les autres magasins.</p>
  </section>;
}

function VerdictCard({ verdict, redeem }: { verdict: VerificationResponse; redeem: RedeemState }) {
  if (redeem.done) return <RedeemedCard done={redeem.done} />;
  // Utilisable mais déjà jugé utilisable ailleurs : orange, l’hôtesse doit appeler son superviseur avant d’accepter.
  const caution = verdict.caution;
  const tone = caution ? 'warning' : resultTone[verdict.result];
  const np = verdict.np;
  return <section className={`verdict verdict-${tone}`} aria-live="assertive">
    <div className="verdict-head">
      <span className="verdict-icon" aria-hidden="true">{tone === 'success' ? '✓' : tone === 'warning' ? '!' : '✕'}</span>
      <div>
        <h2>{caution ? 'Utilisable, mais appelez votre superviseur avant de l’accepter' : resultHeadline[verdict.result]}</h2>
        <p className="mono">{spacedReference(verdict.reference)}</p>
      </div>
      {np && <strong className="verdict-amount">{amountText(np.amount, np.amountType)}</strong>}
    </div>
    <p className="verdict-message">{verdict.message}</p>
    {verdict.result === 'NOT_ALLOWED_HERE' && <p className="verdict-stop" role="alert">
      Bon non autorisé dans votre magasin{np?.shops.length ? ` (réservé aux magasins ${np.shops.join(', ')})` : ''} : ne l’acceptez pas et ne le brûlez pas. Votre superviseur est alerté.
    </p>}
    {verdict.warnings.map((warning) => <p key={warning} className="verdict-alert" role="alert">{warning}</p>)}
    <RedeemBox verdict={verdict} redeem={redeem} />
    {np && <dl className="facts compact">
      {np.typeLabel && <><dt>Type</dt><dd>{np.typeLabel}</dd></>}
      <dt>Fin de validité</dt><dd>{np.expiresAt ? dateTime(np.expiresAt) : 'Aucune'}</dd>
      {np.closureAt && <><dt>{verdict.result === 'DEACTIVATED' ? 'Désactivé le' : 'Utilisé le'}</dt><dd>{dateTime(np.closureAt)}{np.closureShop && verdict.result === 'USED' ? ` · magasin ${np.closureShop}` : ''}</dd></>}
      {np.shops.length > 0 && <><dt>Magasins autorisés</dt><dd>{np.shops.join(', ')}</dd></>}
    </dl>}
    {verdict.lastKnown && <p className="muted small-text">
      Dernier état connu (vérifié le {dateTime(verdict.lastKnown.checkedAt)}) : {verdict.lastKnown.state === 'active' ? 'non utilisé' : verdict.lastKnown.state === 'used' ? 'utilisé' : verdict.lastKnown.state}. Cet état peut avoir changé.
    </p>}
    <p className="muted small-text">Vérifié à {time(verdict.checkedAt)}{verdict.store ? ` · ${verdict.store}` : ''}{verdict.source === 'cache' ? ' · ASTEN injoignable' : ' · source ASTEN'}</p>
  </section>;
}

/* ---------- Page ---------- */

export function VerifyPage() {
  const { user } = useAuth();
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [reference, setReference] = useState('');
  const [camera, setCamera] = useState(false);
  const supervise = can(user, 'supervise');
  const mine = useQuery({ queryKey: ['verifications', 'mine'], queryFn: () => api<Verification[]>('verifications/mine') });
  const redeem = useMutation({
    mutationFn: ({ reference, ticketNumber }: { reference: string; ticketNumber: string }) =>
      api<RedeemResponse>(`verifications/redeem/${encodeURIComponent(reference)}`, { body: { ticketNumber } }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['verifications'] });
      if (supervise) void client.invalidateQueries({ queryKey: ['anomalies'] });
    },
  });
  const verify = useMutation({
    mutationFn: (value: string) => api<VerificationResponse>('verifications', { body: { reference: value } }),
    onMutate: () => redeem.reset(),
    onSuccess: () => {
      setReference('');
      void client.invalidateQueries({ queryKey: ['verifications'] });
      if (supervise) void client.invalidateQueries({ queryKey: ['anomalies'] });
    },
    onSettled: () => input.current?.focus(),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (reference.trim()) verify.mutate(reference);
  };
  const scanned = (code: string) => {
    setCamera(false);
    setReference(code);
    verify.mutate(code);
  };

  return <div className="page verify-page">
    <form className="card verify-form" onSubmit={submit}>
      <label htmlFor="reference">Référence du bon</label>
      <p className="muted small-text">Scannez le code-barres avec la douchette, ou saisissez la référence imprimée sous le code-barres.</p>
      <div className="verify-input">
        <input id="reference" ref={input} value={reference} onChange={(event) => setReference(event.target.value)} autoFocus autoComplete="off"
          inputMode="text" enterKeyHint="search" placeholder="9402 …" maxLength={80} aria-describedby="reference-help" />
        <button disabled={verify.isPending || !reference.trim()}>{verify.isPending ? 'Vérification…' : 'Vérifier'}</button>
      </div>
      {cameraScanAvailable && !camera && <button type="button" className="secondary" onClick={() => setCamera(true)}>Scanner avec la caméra</button>}
      {camera && <CameraScanner onCode={scanned} onClose={() => setCamera(false)} />}
      <p id="reference-help" className="muted small-text">Seul un bon « utilisable » peut être accepté, et il doit être <strong>brûlé</strong> au moment de l’accepter. En cas de doute, appelez votre superviseur.</p>
    </form>

    <ErrorBox error={verify.error} />
    {verify.data && <VerdictCard key={verify.data.id} verdict={verify.data} redeem={{ pending: redeem.isPending, error: redeem.error, done: redeem.data ?? null, run: (ticketNumber) => redeem.mutate({ reference: verify.variables!, ticketNumber }) }} />}

    <section className="card flush">
      <h2>Mes vérifications d’aujourd’hui</h2>
      {mine.isPending ? null : !mine.data?.length ? <Empty title="Aucune vérification aujourd’hui" /> : <div className="scroll">
        <table>
          <thead><tr><th>Heure</th><th>Référence</th><th>Résultat</th><th>Brûlé</th><th className="num">Montant</th></tr></thead>
          <tbody>{mine.data.slice(0, 30).map((row) => <tr key={row.id}>
            <td className="nowrap">{time(row.at)}</td>
            <td className="mono">{supervise ? <Link to={`/bons/${row.reference}`}>{spacedReference(row.reference)}</Link> : spacedReference(row.reference)}</td>
            <td><Tone tone={resultTone[row.result]}>{resultLabel[row.result]}</Tone></td>
            <td>{row.redeemedAt ? <Tone tone="success">Brûlé à {time(row.redeemedAt)}{row.ticketNumber ? ` · ticket ${row.ticketNumber}` : ""}</Tone> : null}</td>
            <td className="num">{currency(row.amount)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </section>
  </div>;
}
