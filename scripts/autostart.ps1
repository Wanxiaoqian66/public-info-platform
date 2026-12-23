# Boot / logon autostart: bring up the platform, then the cloudflared tunnel.
# Idempotent - safe to run repeatedly.
# ASCII only on purpose (Windows PowerShell 5.1 reads .ps1 as ANSI/GBK).
param([int]$Port = 8787, [int]$WaitSeconds = 40, [switch]$Restart)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$dataDir = Join-Path $root 'data'
$log = Join-Path $dataDir 'autostart.log'
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null

function Write-Log($msg) {
  $line = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '  ' + $msg
  Add-Content -Path $log -Value $line -Encoding UTF8
}

function Test-Port {
  return [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
}

function Resolve-Node {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $bundled = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
  if (Test-Path $bundled) { return $bundled }
  return $null
}

Write-Log '--- autostart begin ---'

# 1) platform
if ($Restart -and (Test-Port)) {
  $pidList = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty OwningProcess -Unique)
  foreach ($procId in $pidList) {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$procId" -ErrorAction SilentlyContinue
    if (-not $proc -or $proc.Name -ne 'node.exe' -or $proc.CommandLine -notlike '*server/server.js*') {
      Write-Log "ERROR: refusing to stop unexpected process on port $Port (pid=$procId)"
      exit 1
    }
    Write-Log "stopping existing platform pid=$procId for code reload"
    Stop-Process -Id $procId -Force -ErrorAction Stop
  }
  for ($i = 0; $i -lt 20; $i++) {
    if (-not (Test-Port)) { break }
    Start-Sleep -Milliseconds 500
  }
  if (Test-Port) {
    Write-Log "ERROR: port $Port is still occupied after stopping old platform"
    exit 1
  }
}

if (Test-Port) {
  Write-Log "platform already listening on port $Port"
} else {
  $node = Resolve-Node
  if (-not $node) {
    Write-Log 'ERROR: node.exe not found (checked PATH and bundled runtime)'
    exit 1
  }
  Write-Log "starting platform -> $node server/server.js --lan"
  Start-Process -FilePath $node -ArgumentList 'server/server.js', '--lan' -WorkingDirectory $root -WindowStyle Hidden
  for ($i = 0; $i -lt $WaitSeconds; $i++) {
    Start-Sleep -Seconds 1
    if (Test-Port) { break }
  }
  if (Test-Port) {
    Write-Log 'platform is up'
  } else {
    Write-Log 'ERROR: platform did not start within the wait window'
    exit 1
  }
}

# 2) cloudflared tunnel (tunnel.ps1 skips when already running)
$tunnelLog = Join-Path $dataDir ("tunnel-step-" + $PID + ".log")
& (Join-Path $PSScriptRoot 'tunnel.ps1') -Port $Port *> $tunnelLog

if (Test-Path (Join-Path $dataDir 'tunnel.json')) {
  $url = (Get-Content (Join-Path $dataDir 'tunnel.json') -Raw | ConvertFrom-Json).publicUrl
  Write-Log "public url: $url"
} else {
  Write-Log 'WARNING: no tunnel.json produced'
}

# 3) persistent health watchdog (idempotent)
& (Join-Path $PSScriptRoot 'restart-watchdog.ps1') *> (Join-Path $dataDir ("watchdog-step-" + $PID + ".log"))

Write-Log '--- autostart end ---'
