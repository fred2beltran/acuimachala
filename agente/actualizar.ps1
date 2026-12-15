# Actualiza el agente instalado en C:\acuimachala-agente con agente.mjs, asientos.mjs, centros-costo.mjs, movimientos-inventario.mjs y package.json de esta carpeta.
# Ejecutar como administrador. No toca el .env ni node_modules. Se puede volver a ejecutar.
$ErrorActionPreference = "Stop"
$dir  = "C:\acuimachala-agente"
$name = "AcuimachalaAgente"
$src  = $PSScriptRoot

$bak = Join-Path $dir ("respaldo-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
New-Item -ItemType Directory $bak | Out-Null
Copy-Item "$dir\agente.mjs", "$dir\package.json" $bak
foreach ($f in "asientos.mjs", "centros-costo.mjs", "movimientos-inventario.mjs") { if (Test-Path "$dir\$f") { Copy-Item "$dir\$f" $bak } }

# Detener y esperar a que la tarea quede detenida: si sigue "En ejecución", Start no arranca otra.
Stop-ScheduledTask -TaskName $name
for ($i = 0; $i -lt 20 -and (Get-ScheduledTask -TaskName $name).State -eq "Running"; $i++) { Start-Sleep -Milliseconds 500 }

Copy-Item "$src\agente.mjs", "$src\asientos.mjs", "$src\centros-costo.mjs", "$src\movimientos-inventario.mjs", "$src\package.json", "$src\README.md" $dir -Force
Start-ScheduledTask -TaskName $name

# Esperar hasta 20 s a que responda.
$s = $null
for ($i = 0; $i -lt 20 -and -not $s; $i++) {
  Start-Sleep -Seconds 1
  try { $s = Invoke-RestMethod "http://127.0.0.1:8787/salud" -TimeoutSec 2 } catch { }
}
if ($s) {
  "Agente en marcha, versión $($s.version). Respaldo en $bak"
} else {
  "El agente no responde (tarea: $((Get-ScheduledTask -TaskName $name).State)). Para volver atrás, copia los archivos de $bak a $dir y ejecuta: Start-ScheduledTask $name"
}
