# Restart the watchdog as a detached process.
#
# Why this exists: a process started from a terminal/IDE session is a child of that
# session. When the session closes (app exit, IDE shutdown), Windows may tear down the
# whole process tree and take the watchdog with it. Creating the process through the WMI
# service instead makes it a child of WmiPrvSE.exe, so it survives.
#
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\restart-watchdog.ps1
# ASCII only - Windows PowerShell 5.1 reads .ps1 as ANSI/GBK.
param([switch]$Restart)

$root = Split-Path -Parent $PSScriptRoot
$ps = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$script = Join-Path $root 'scripts\watchdog.ps1'
$log = Join-Path $root 'data\restart-watchdog.log'

function Write-Log($msg) {
  Add-Content -Path $log -Value ((Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '  ' + $msg) -Encoding UTF8
}

$existing = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
  Where-Object { $_.CommandLine -like '*watchdog.ps1*' -and $_.CommandLine -like '*-Loop*' }

if ($existing -and -not $Restart) {
  Write-Host ("watchdog already running: PID " + ($existing.ProcessId -join ','))
  Write-Log ("already running: " + ($existing.ProcessId -join ','))
  exit 0
}

if ($existing -and $Restart) {
  Write-Host ("stopping existing watchdog: PID " + ($existing.ProcessId -join ','))
  $existing | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 1
}

# NOTE: launch through conhost.exe --headless.
# -WindowStyle Hidden alone is NOT enough on this machine: Windows Terminal is the default
# terminal app, so every new PowerShell console gets delegated to wt.exe and shows a window.
# conhost --headless gives the process a console with no window at all.
$conhost = "$env:SystemRoot\System32\conhost.exe"
$cmd = '"' + $conhost + '" --headless "' + $ps + '" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $script + '" -Loop'
$result = ([wmiclass]'Win32_Process').Create($cmd, $root)

if ($result.ReturnValue -eq 0) {
  Write-Host ("watchdog started detached, PID " + $result.ProcessId)
  Write-Log ("started detached, PID " + $result.ProcessId)
} else {
  Write-Host ("failed to start watchdog, ReturnValue=" + $result.ReturnValue)
  Write-Log ("failed, ReturnValue=" + $result.ReturnValue)
}
