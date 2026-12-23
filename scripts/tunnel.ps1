# Start a cloudflared quick tunnel that exposes the local platform to the internet.
# Usage:  powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\tunnel.ps1 [-Port 8787]
# Notes:  ASCII only on purpose - Windows PowerShell 5.1 reads .ps1 as ANSI/GBK,
#         so non-ASCII text in this file would break parsing.
param([int]$Port = 8787, [switch]$Restart, [int]$WaitSeconds = 45)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $root 'tools\cloudflared.exe'
$log = Join-Path $root 'data\tunnel.log'
$info = Join-Path $root 'data\tunnel.json'

function Test-TunnelHealth($url) {
  if (-not $url) { return $false }
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri ($url.TrimEnd('/') + '/api/health') -TimeoutSec 12 -MaximumRedirection 0
    return [bool]($r.StatusCode -in @(200, 301, 302, 401, 403))
  } catch {
    $status = 0
    if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
    return [bool]($status -in @(200, 301, 302, 401, 403))
  }
}

if (-not (Test-Path $exe)) {
  Write-Host "cloudflared not found: $exe" -ForegroundColor Red
  exit 1
}

$running = Get-Process cloudflared -ErrorAction SilentlyContinue
$existingUrl = $null
if (Test-Path $info) {
  try { $existingUrl = (Get-Content $info -Raw | ConvertFrom-Json).publicUrl } catch {}
}

if ($running -and -not $Restart -and (Test-TunnelHealth $existingUrl)) {
  Write-Host ("cloudflared tunnel is healthy (PID " + ($running.Id -join ',') + ").") -ForegroundColor Green
  Write-Host ("  Public URL : " + $existingUrl)
  exit 0
}

if ($running) {
  Write-Host 'Stopping unhealthy cloudflared tunnel...' -ForegroundColor Yellow
  $targets = $running | Where-Object { -not $_.Path -or $_.Path -eq $exe }
  if ($targets) { $targets | Stop-Process -Force -ErrorAction SilentlyContinue }
  for ($i = 0; $i -lt 20; $i++) {
    if (-not (Get-Process cloudflared -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 500
  }
}

if (-not (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)) {
  Write-Host "WARNING: nothing is listening on port $Port. Start the platform first (npm run lan)." -ForegroundColor Yellow
}

New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null
if (Test-Path $log) { Remove-Item $log -Force }

Write-Host "Creating tunnel to http://127.0.0.1:$Port ..."
$cfArgs = @('tunnel', '--url', "http://127.0.0.1:$Port", '--no-autoupdate', '--protocol', 'http2')
Start-Process -FilePath $exe -ArgumentList $cfArgs -RedirectStandardError $log -WindowStyle Hidden

$url = $null
$loops = [Math]::Max(20, [int]($WaitSeconds * 1.25))
for ($i = 0; $i -lt $loops; $i++) {
  Start-Sleep -Milliseconds 800
  if (Test-Path $log) {
    $m = Select-String -Path $log -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($m) { $url = $m.Matches[0].Value; break }
  }
}

if (-not $url) {
  Write-Host 'Could not read the tunnel URL. Check data\tunnel.log.' -ForegroundColor Red
  exit 1
}

$record = [ordered]@{
  publicUrl = $url
  localUrl  = "http://127.0.0.1:$Port"
  startedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  note      = 'Temporary public URL; it changes whenever the tunnel restarts. External access requires the access password.'
}
# Write UTF-8 WITHOUT BOM: PowerShell 5.1's "-Encoding UTF8" adds a BOM,
# which makes JSON.parse fail in Node (the dashboard would then miss the URL).
$json = $record | ConvertTo-Json
$writer = New-Object System.IO.StreamWriter($info, $false, (New-Object System.Text.UTF8Encoding($false)))
$writer.Write($json)
$writer.Close()

$healthy = $false
for ($i = 0; $i -lt 45; $i++) {
  if (Test-TunnelHealth $url) { $healthy = $true; break }
  Start-Sleep -Seconds 2
}
if (-not $healthy) {
  Write-Host ("Tunnel URL was created but health check failed: " + $url) -ForegroundColor Red
  Write-Host 'Check data\tunnel.log for cloudflared connection errors.'
  exit 1
}

Write-Host ''
Write-Host 'Tunnel is up' -ForegroundColor Green
Write-Host ("  Public URL : " + $url)
Write-Host '  Access     : requires the password stored in data\auth.json'
Write-Host '  Stop       : Stop-Process -Name cloudflared'
