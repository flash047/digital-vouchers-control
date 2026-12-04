# Simule, dans le simulateur ASTEN, l'utilisation d'un bon dans un magasin équipé d'une caisse ASTEN
# (clôture du paiement numéroté), ou l'annulation de cette clôture (-Annuler : bon de nouveau ouvert).
# Sert à démontrer la surveillance : bon vérifié « utilisable » dans un magasin sans ASTEN puis utilisé en caisse ASTEN.
# Ne jamais utiliser contre le vrai serveur ASTEN.
# Usage : .\scripts\simuler-passage-caisse.ps1 -Reference 94020000000000000001 [-Magasin 1024] [-Annuler]
param(
  [Parameter(Mandatory = $true)][string]$Reference,
  [string]$Magasin = '1024',
  [switch]$Annuler
)
$ErrorActionPreference = 'Continue'
Set-Location (Split-Path $PSScriptRoot -Parent)
$mode = if ($Annuler) { 'reopen' } else { 'close' }
$code = @'
const [reference, shop, mode] = process.argv.slice(1);
const base = 'http://127.0.0.1:3001/api_loy/np/';
const headers = { 'Content-Type': 'application/json', Authorization: 'Token ' + process.env.ASTEN_SIM_TOKEN };
(async () => {
  const list = await (await fetch(base + '?reference=' + encodeURIComponent(reference), { headers })).json();
  if (!list.results || !list.results.length) { console.error('Aucun NP ASTEN pour ' + reference); process.exit(1); }
  const body = mode === 'close' ? { closure_date: new Date().toISOString(), closure_shop: shop } : { closure_date: null, closure_shop: null };
  const r = await fetch(base + list.results[0].id + '/', { method: 'PATCH', headers, body: JSON.stringify(body) });
  const json = await r.json();
  console.log('HTTP ' + r.status + ' ' + JSON.stringify(r.ok ? { reference: json.reference, closure_date: json.closure_date, closure_shop: json.closure_shop } : json));
  process.exit(r.ok ? 0 : 1);
})().catch((e) => { console.error(e.message); process.exit(1); });
'@
docker compose exec -T asten node -e $code $Reference $Magasin $mode
if ($LASTEXITCODE -eq 0) {
  $label = if ($Annuler) { 'Clôture annulée (bon de nouveau ouvert)' } else { 'NP clôturé (bon utilisé en caisse ASTEN)' }
  Write-Output "$label. Le worker le détectera à la prochaine synchronisation (60 s par défaut)."
}
