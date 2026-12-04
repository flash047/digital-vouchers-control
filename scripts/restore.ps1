# Restaure une sauvegarde : REMPLACE toutes les données actuelles.
# Usage : .\scripts\restore.ps1 -File backups\dvc-20261204-120000.dump
param([Parameter(Mandatory = $true)][string]$File)
$ErrorActionPreference = 'Continue'
Set-Location (Split-Path $PSScriptRoot -Parent)
if (-not (Test-Path $File)) { throw "Fichier introuvable : $File" }
$answer = Read-Host "Toutes les données actuelles seront remplacées par $File. Tapez RESTAURER pour confirmer"
if ($answer -ne 'RESTAURER') { Write-Output 'Restauration annulée.'; exit 1 }
docker compose stop web api worker asten 2>&1 | Out-Null
docker compose cp $File db:/tmp/restore.dump
docker compose exec -T db pg_restore -U dvc -d dvc --clean --if-exists --no-owner --single-transaction /tmp/restore.dump
if ($LASTEXITCODE -ne 0) { throw "La restauration a échoué (code $LASTEXITCODE)." }
docker compose up -d --wait
Write-Output 'Restauration terminée.'
