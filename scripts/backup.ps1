# Sauvegarde PostgreSQL au format personnalisé dans .\backups
# Usage : .\scripts\backup.ps1
$ErrorActionPreference = 'Continue'
Set-Location (Split-Path $PSScriptRoot -Parent)
New-Item -ItemType Directory -Force backups | Out-Null
docker compose --profile backup run --rm backup
if ($LASTEXITCODE -ne 0) { throw "La sauvegarde a échoué (code $LASTEXITCODE)." }
Get-ChildItem backups -Filter 'dvc-*.dump' | Sort-Object LastWriteTime -Descending | Select-Object -First 5 Name, Length, LastWriteTime
