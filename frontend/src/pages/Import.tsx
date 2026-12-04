import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ReactNode, useState } from 'react';
import { api, Role, User } from '../api';
import { roleLabel, Tone as ToneName } from '../format';
import { ErrorBox, PageHeader, Tone } from '../ui';

/* ---------- Types renvoyés par l'API ---------- */

type StoreLine = { line: number; name: string; code: string | null; city: string | null; checkoutType: 'ASTEN' | 'OTHER' | null; action: 'create' | 'update' | 'unchanged' | 'error'; errors: string[] };
type UserLine = { line: number; email: string; fullName: string; role: Role | null; storeName: string | null; action: 'create' | 'existing' | 'error'; errors: string[] };
type Plan<L> = { lines: L[]; summary: Record<string, number> };
type Created = User & { temporaryPassword: string };

const actions: Record<string, [string, ToneName]> = {
  create: ['À créer', 'success'], update: ['À mettre à jour', 'info'], unchanged: ['Inchangé', 'neutral'],
  existing: ['Existe déjà (ignoré)', 'neutral'], error: ['Erreur', 'danger'],
};
const done: Record<string, string> = { create: 'Créé', update: 'Mis à jour' };

/* ---------- Fichiers ---------- */

/** Excel enregistre le « CSV (séparateur : point-virgule) » en Windows-1252 et le « CSV UTF-8 » en UTF-8. */
async function readText(file: File): Promise<string> {
  const bytes = await file.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}

/** Code à zéro initial (« 035 ») écrit ="035" : Excel le garde tel quel à l'ouverture (sinon il devient 35). */
const cell = (value: string) => /^0\d+$/.test(value) ? `="${value}"` : /[;"\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
/** CSV point-virgule avec BOM : s'ouvre directement dans Excel, accents compris. */
function download(name: string, rows: string[][]) {
  const blob = new Blob([String.fromCharCode(0xfeff) + rows.map((row) => row.map(cell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

const storeTemplate = [['Nom', 'Code ASTEN', 'Ville', 'Type de caisse'], ['PROSUMA Cocody Angré', '035', 'Abidjan', 'Autre'], ['PROSUMA Bouaké Centre', '205', 'Bouaké', 'ASTEN']];
const userTemplate = [['E-mail', 'Nom complet', 'Rôle', 'Magasin'],
  ['awa.kone@exemple.ci', 'Awa Koné', 'Hôtesse', '035'], ['jean.kouassi@exemple.ci', 'Jean Kouassi', 'RAF', '205'], ['marie.yao@exemple.ci', 'Marie Yao', 'Superviseur', '']];

/* ---------- Une étape d'import ---------- */

function ImportStep<L extends { line: number; action: string; errors: string[] }, R extends Plan<L>>({ step, title, help, template, endpoint, columns, row, onDone }: {
  step: number; title: string; help: ReactNode; template: [string, string[][]]; endpoint: string;
  columns: string[]; row: (line: L) => ReactNode[]; onDone: (result: R) => void;
}) {
  const [csv, setCsv] = useState<{ name: string; text: string } | null>(null);
  const [plan, setPlan] = useState<Plan<L> | null>(null);
  const [result, setResult] = useState<R | null>(null);
  const preview = useMutation({ mutationFn: (text: string) => api<Plan<L>>(`${endpoint}/preview`, { body: { csv: text } }), onSuccess: setPlan });
  const commit = useMutation({
    mutationFn: () => api<R>(endpoint, { body: { csv: csv!.text } }),
    onSuccess: (data) => { setResult(data); setPlan(null); onDone(data); },
  });
  const choose = async (file: File | undefined) => {
    setPlan(null); setResult(null); preview.reset(); commit.reset();
    if (!file) return setCsv(null);
    const text = await readText(file);
    setCsv({ name: file.name, text });
    preview.mutate(text);
  };
  const errors = plan?.summary.error ?? 0;
  const writes = (plan?.summary.create ?? 0) + (plan?.summary.update ?? 0);
  const shown = result ?? plan;

  return <section className="card import-step">
    <div className="import-head">
      <h2><span className="step-number">{step}</span>{title}</h2>
      <button type="button" className="secondary small" onClick={() => download(template[0], template[1])}>Télécharger le modèle</button>
    </div>
    <div className="muted small-text">{help}</div>
    <label className="file-drop">
      <input type="file" accept=".csv,text/csv,.txt" onChange={(event) => { void choose(event.target.files?.[0]); event.target.value = ''; }} />
      <span>{csv ? <>Fichier : <strong>{csv.name}</strong> · choisir un autre fichier</> : 'Choisir un fichier CSV…'}</span>
    </label>
    <ErrorBox error={preview.error ?? commit.error} />
    {preview.isPending && <p className="muted">Analyse du fichier…</p>}
    {shown && <>
      <div className="import-summary">
        {Object.entries(shown.summary).map(([action, count]) => <Tone key={action} tone={actions[action][1]}>{result && done[action] ? done[action] : actions[action][0]} : {count}</Tone>)}
      </div>
      {plan && errors > 0 && <p className="alert">{errors} ligne{errors > 1 ? 's' : ''} en erreur : corrigez le fichier puis choisissez-le à nouveau. Rien n’a été enregistré.</p>}
      <div className="scroll import-table"><table>
        <thead><tr><th className="num">Ligne</th>{columns.map((column) => <th key={column}>{column}</th>)}<th>Résultat</th></tr></thead>
        <tbody>{shown.lines.map((line) => <tr key={line.line} className={line.action === 'error' ? 'row-error' : undefined}>
          <td className="num muted">{line.line}</td>{row(line).map((value, i) => <td key={i}>{value}</td>)}
          <td>{line.action === 'error' ? <span className="error-text">{line.errors.join(' ')}</span>
            : <Tone tone={actions[line.action][1]}>{result && done[line.action] ? done[line.action] : actions[line.action][0]}</Tone>}</td>
        </tr>)}</tbody>
      </table></div>
      {plan && !errors && <div className="modal-actions">
        <button disabled={!writes || commit.isPending} onClick={() => commit.mutate()}>
          {commit.isPending ? 'Import en cours…' : writes ? `Importer (${writes} ligne${writes > 1 ? 's' : ''})` : 'Rien à importer'}
        </button>
      </div>}
    </>}
  </section>;
}

/* ---------- Page ---------- */

export function ImportPage() {
  const client = useQueryClient();
  const [created, setCreated] = useState<Created[]>([]);
  const [saved, setSaved] = useState(false);
  const passwordsFile = () => {
    download(`comptes-mots-de-passe-${new Date().toISOString().slice(0, 10)}.csv`, [
      ['Nom complet', 'E-mail (identifiant)', 'Rôle', 'Magasin', 'Mot de passe temporaire'],
      ...created.map((user) => [user.fullName, user.email, roleLabel[user.role], user.store?.name ?? 'Tous', user.temporaryPassword]),
    ]);
    setSaved(true);
  };

  return <div className="page">
    <PageHeader title="Import en masse" subtitle="Magasins et comptes depuis un fichier Excel enregistré au format CSV" />

    <ImportStep<StoreLine, Plan<StoreLine>> step={1} title="Magasins" endpoint="imports/stores"
      template={['modele-magasins.csv', storeTemplate]}
      help={<>Colonnes : <strong>Nom</strong> (obligatoire), <strong>Code ASTEN</strong> (le code magasin des « magasins autorisés » des bons et de la clôture), <strong>Ville</strong>, <strong>Type de caisse</strong> (ASTEN ou Autre ; Autre par défaut : seuls ces magasins brûlent les bons dans l’application). Codes à zéro initial (035) : gardez le modèle tel quel ou formatez la colonne en « Texte », sinon Excel écrit 35.
        Un magasin déjà présent (même code, sinon même nom) est mis à jour.</>}
      columns={['Nom', 'Code ASTEN', 'Ville', 'Caisse']}
      row={(line) => [line.name, <span className="mono">{line.code ?? '—'}</span>, line.city ?? '—', line.checkoutType === 'ASTEN' ? 'ASTEN' : line.checkoutType ? 'Autre' : '—']}
      onDone={() => void client.invalidateQueries({ queryKey: ['stores'] })} />

    <ImportStep<UserLine, Plan<UserLine> & { created: Created[] }> step={2} title="Comptes" endpoint="imports/users"
      template={['modele-comptes.csv', userTemplate]}
      help={<>Colonnes : <strong>E-mail</strong> (identifiant de connexion), <strong>Nom complet</strong>, <strong>Rôle</strong> (Hôtesse, RAF, Superviseur ou Administrateur)
        et <strong>Magasin</strong> (code ASTEN ou nom ; obligatoire pour une hôtesse et un RAF, vide pour un superviseur de tous les magasins).
        Importez d’abord les magasins. Un compte dont l’e-mail existe déjà n’est pas modifié.</>}
      columns={['E-mail', 'Nom complet', 'Rôle', 'Magasin']}
      row={(line) => [line.email, line.fullName, line.role ? roleLabel[line.role] : '—', line.storeName ?? '—']}
      onDone={(result) => { setCreated(result.created); setSaved(false); void client.invalidateQueries({ queryKey: ['users'] }); }} />

    {created.length > 0 && <section className="card import-passwords">
      <h2>Mots de passe temporaires ({created.length} compte{created.length > 1 ? 's' : ''} créé{created.length > 1 ? 's' : ''})</h2>
      <p className="alert">Ces mots de passe ne seront plus jamais affichés. Téléchargez le fichier maintenant, remettez à chacun son mot de passe par un canal sûr,
        puis supprimez le fichier. Chaque utilisateur devra choisir son propre mot de passe à la première connexion.</p>
      <div className="modal-actions">
        <button onClick={passwordsFile}>{saved ? 'Télécharger à nouveau' : 'Télécharger les identifiants et mots de passe'}</button>
      </div>
    </section>}
  </div>;
}
