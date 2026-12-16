# Agrega un servidor host:puerto a PERMITIR en C:\acuimachala-agente\.env y reinicia AcuimachalaAgente.
# Ejecutar en PowerShell como Administrador. No toca CLAVE_AGENTE ni otras variables.
param(
  [string]$Servidor = "10.100.46.35:54320",
  [string]$Dir = "C:\acuimachala-agente",
  [string]$TaskName = "AcuimachalaAgente"
)

$ErrorActionPreference = "Stop"
$envPath = Join-Path $Dir ".env"
if (-not (Test-Path $envPath)) { throw "No se encontró $envPath" }

$lines = Get-Content $envPath
$changed = $false
$found = $false
$updated = foreach ($line in $lines) {
  if ($line -match '^\s*PERMITIR\s*=\s*(.*)$') {
    $found = $true
    [string[]]$vals = @($Matches[1] -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    if ($vals -notcontains $Servidor) {
      $vals = @($vals) + $Servidor
      $changed = $true
    }
    "PERMITIR=" + ($vals -join ',')
  } else {
    $line
  }
}
if (-not $found) {
  $updated += "PERMITIR=$Servidor"
  $changed = $true
}

if ($changed) {
  $bak = "$envPath.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
  Copy-Item $envPath $bak -Force
  Set-Content -Path $envPath -Value $updated -Encoding UTF8
  Write-Host "PERMITIR actualizado (respaldo en $bak)."
} else {
  Write-Host "$Servidor ya estaba en PERMITIR."
}

Get-Content $envPath | Where-Object { $_ -match '^\s*PERMITIR\s*=' }

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) {
  Stop-ScheduledTask -TaskName $TaskName
  for ($i = 0; $i -lt 20 -and (Get-ScheduledTask -TaskName $TaskName).State -eq "Running"; $i++) { Start-Sleep -Milliseconds 500 }
  Start-ScheduledTask -TaskName $TaskName
} elseif (Get-Service -Name $TaskName -ErrorAction SilentlyContinue) {
  Restart-Service -Name $TaskName
} else {
  Write-Warning "No se encontró la tarea ni el servicio '$TaskName'. Reinicia el proceso del agente manualmente."
}

$s = $null
for ($i = 0; $i -lt 20 -and -not $s; $i++) {
  Start-Sleep -Seconds 1
  try { $s = Invoke-RestMethod "http://127.0.0.1:8787/salud" -TimeoutSec 2 } catch {}
}
if ($s) {
  Write-Host "Agente activo: versión $($s.version)"
} else {
  Write-Warning "El agente aún no responde en http://127.0.0.1:8787/salud. Revisa la tarea $TaskName."
}
