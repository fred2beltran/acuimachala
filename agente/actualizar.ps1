# Actualiza el agente instalado en C:\acuimachala-agente con agente.mjs y package.json de esta carpeta.
# Ejecutar como administrador. No toca el .env ni node_modules.
$ErrorActionPreference = "Stop"
$dir  = "C:\acuimachala-agente"
$name = "AcuimachalaAgente"
$src  = $PSScriptRoot

$bak = Join-Path $dir ("respaldo-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
New-Item -ItemType Directory $bak | Out-Null
Copy-Item "$dir\agente.mjs", "$dir\package.json" $bak

Stop-ScheduledTask -TaskName $name
Copy-Item "$src\agente.mjs", "$src\package.json", "$src\README.md" $dir -Force
Start-ScheduledTask -TaskName $name

Start-Sleep -Seconds 3
try {
  $s = Invoke-RestMethod "http://127.0.0.1:8787/salud" -TimeoutSec 10
  "Agente en marcha, versión $($s.version). Respaldo en $bak"
} catch {
  "El agente no responde: $($_.Exception.Message). Para volver atrás, copia los archivos de $bak a $dir y reinicia la tarea."
}
