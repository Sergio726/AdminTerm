# Prueba el cierre real de la app, el que el selftest no puede ejercer porque
# necesita salir con un codigo: abre AdminTerm con un perfil de datos aparte y
# varias pestanas, cierra la ventana como lo haria el usuario y comprueba que
# el proceso principal y todas sus shells terminan.
#
#   npm run test:cierre
#   powershell -NoProfile -File scripts/probar-cierre.ps1 -Exe dist\win-unpacked\AdminTerm.exe -AppArg ""
param(
  [string]$Exe = (Join-Path $PSScriptRoot '..\node_modules\electron\dist\electron.exe'),
  [string]$AppArg = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path,
  [int]$Wait = 20
)

$profileDir = Join-Path $env:TEMP ('adminterm-cierre-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $profileDir | Out-Null

# Tres pestanas restauradas: el cierre tiene que llevarselas todas.
$pane = @{ shellKey = 'powershell'; cwd = $env:USERPROFILE; flex = 1 }
$tab = @{ direction = 'row'; activePane = 0; panes = @($pane) }
$seed = @{
  settingsVersion = 2; autoElevate = $false; restoreSession = $true; showRecentOnStart = $false
  session = @{ activeIndex = 0; tabs = @($tab, $tab, $tab) }
}
[IO.File]::WriteAllText((Join-Path $profileDir 'settings.json'), ($seed | ConvertTo-Json -Depth 8))

$argsList = @()
if ($AppArg) { $argsList += ('"' + $AppArg + '"') }
$argsList += '--no-elevate'
$argsList += ('--user-data-dir="' + $profileDir + '"')
$p = Start-Process -FilePath $Exe -ArgumentList $argsList -PassThru

$deadline = (Get-Date).AddSeconds(40)
while ((Get-Date) -lt $deadline) {
  $p.Refresh()
  if ($p.MainWindowHandle -ne 0) { break }
  Start-Sleep -Milliseconds 300
}
if ($p.MainWindowHandle -eq 0) {
  'FALLO: no aparecio la ventana'
  Stop-Process -Id $p.Id -Force
  exit 2
}
Start-Sleep 8

function Get-Tree([int]$root) {
  $all = Get-CimInstance Win32_Process
  $found = @()
  $queue = @($root)
  while ($queue.Count) {
    $cur = $queue[0]
    $queue = @($queue | Select-Object -Skip 1)
    foreach ($c in ($all | Where-Object { $_.ParentProcessId -eq $cur })) {
      $found += $c
      $queue += [int]$c.ProcessId
    }
  }
  $found
}

$tree = @(Get-Tree $p.Id)
$ids = @($p.Id) + @($tree | ForEach-Object { [int]$_.ProcessId })
'antes de cerrar: ' + (($tree | Group-Object Name | ForEach-Object { "$($_.Name) x$($_.Count)" }) -join ', ')

[void]$p.CloseMainWindow()
$t0 = Get-Date
$mainGone = $null
while (((Get-Date) - $t0).TotalSeconds -lt $Wait) {
  $alive = @($ids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
  if (-not ($alive -contains $p.Id) -and -not $mainGone) { $mainGone = ((Get-Date) - $t0).TotalSeconds }
  if ($alive.Count -eq 0) { break }
  Start-Sleep -Milliseconds 250
}

$alive = @($ids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
$code = 0
if ($mainGone) { 'proceso principal terminado en {0:N1} s' -f $mainGone } else { "FALLO: proceso principal colgado tras $Wait s"; $code = 1 }
if ($alive.Count) {
  'FALLO: quedan vivos: ' + (($alive | ForEach-Object { $q = Get-Process -Id $_ -ErrorAction SilentlyContinue; if ($q) { "$_ $($q.ProcessName)" } }) -join ', ')
  foreach ($id in $alive) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
  $code = 1
} else {
  'no queda ningun proceso'
}
Start-Sleep 1
Remove-Item -Recurse -Force $profileDir -ErrorAction SilentlyContinue
exit $code
