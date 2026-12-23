# Watchdog: keep the platform and the cloudflared tunnel alive.
# Idempotent; safe to run repeatedly (logon entry, or manual run).
# ASCII only - Windows PowerShell 5.1 reads .ps1 as ANSI/GBK.
param([int]$Port = 8787, [switch]$Loop, [int]$IntervalSec = 120)
if (-not $Port) { $Port = 8787 }
$script:ListenPort = $Port

$root = Split-Path -Parent $PSScriptRoot
$dataDir = Join-Path $root 'data'
$log = Join-Path $dataDir 'watchdog.log'
$runLog = Join-Path $dataDir ("watchdog-run-" + $PID + ".log")
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null

function Write-Log($msg) {
  Add-Content -Path $log -Value ((Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '  ' + $msg) -Encoding UTF8
}
function Test-Port {
  return [bool](Get-NetTCPConnection -LocalPort $script:ListenPort -State Listen -ErrorAction SilentlyContinue)
}
function Test-Tunnel {
  $info = Join-Path $dataDir 'tunnel.json'
  if (-not (Test-Path $info)) { return $false }
  try {
    $url = (Get-Content $info -Raw | ConvertFrom-Json).publicUrl
    if (-not $url) { return $false }
    try {
      $r = Invoke-WebRequest -UseBasicParsing -Uri ($url.TrimEnd('/') + '/api/health') -TimeoutSec 12 -MaximumRedirection 0
      return [bool]($r.StatusCode -in @(200, 301, 302, 401, 403))
    } catch {
      $status = 0
      if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
      return [bool]($status -in @(200, 301, 302, 401, 403))
    }
  } catch {
    return $false
  }
}

function Invoke-Check {
  $platform = Test-Port
  $tunnel = Test-Tunnel

  if ($platform -and $tunnel) {
    # All good: write a single heartbeat per day so the log stays small.
    $stamp = (Get-Date).ToString('yyyy-MM-dd')
    if (-not (Test-Path $log) -or -not (Select-String -Path $log -Pattern "heartbeat $stamp" -Quiet)) {
      Write-Log "heartbeat $stamp - platform and tunnel OK"
    }
    return
  }

  if (-not $platform) {
    Write-Log 'platform is DOWN -> restarting (platform + tunnel)'
  } else {
    Write-Log 'tunnel is DOWN -> restarting tunnel only'
  }

  # Reuse autostart.ps1: it brings up the platform, creates the tunnel and writes tunnel.json (idempotent).
  & (Join-Path $PSScriptRoot 'autostart.ps1') -Port $script:ListenPort *> $runLog

  $ok = (Test-Port) -and (Test-Tunnel)
  Write-Log ("restart finished: platform=" + (Test-Port) + " tunnel=" + (Test-Tunnel) + " ok=" + $ok)
  if ($ok -and (Test-Path (Join-Path $dataDir 'tunnel.json'))) {
    $url = (Get-Content (Join-Path $dataDir 'tunnel.json') -Raw | ConvertFrom-Json).publicUrl
    Write-Log "current public url: $url"
  }
}

if ($Loop) {
  Write-Log "watchdog loop started (interval ${IntervalSec}s, port $script:ListenPort)"
  while ($true) {
    try { Invoke-Check } catch { Write-Log ('watchdog error: ' + $_.Exception.Message) }
    Start-Sleep -Seconds $IntervalSec
  }
} else {
  Invoke-Check
}
