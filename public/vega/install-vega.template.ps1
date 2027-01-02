# NovaxAI Vega - Windows home engine installer
# Installs the local model runtime, starts it, opens a secure tunnel and
# registers the tunnel address with the NovaxAI server so the site can use it.
#
# Run:  install-vega.bat   (double click, accepts the elevation prompt)
#
# Nothing here is billed. Everything installed is free software.

param(
  [string]$Server  = "https://novaxai-c7ak.onrender.com",
  [string]$Token   = "__VEGA_TOKEN__",
  [string]$Model   = "hf.co/dicta-il/DictaLM-3.0-Nemotron-12B-Instruct-GGUF:Q4_K_M",
  [string]$Root    = "$env:LOCALAPPDATA\NovaxAI"
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Say($msg) { Write-Host "  $msg" -ForegroundColor Gray }
function Ok($msg)  { Write-Host "  $msg" -ForegroundColor Green }
function Warn($msg){ Write-Host "  $msg" -ForegroundColor Yellow }

Write-Host ""
Write-Host "  NovaxAI - Vega home engine" -ForegroundColor White
Write-Host "  --------------------------" -ForegroundColor DarkGray
Write-Host ""

if (-not $Token) {
  Warn "No setup token was supplied. Ask for a fresh installer link."
  exit 1
}

New-Item -ItemType Directory -Force -Path $Root | Out-Null
New-Item -ItemType Directory -Force -Path "$Root\logs" | Out-Null

# ------------------------------------------------------- 0. stay awake, queue
# A home engine is only useful while the machine is running, so while it is
# plugged in we stop Windows from sleeping. The undo line is in the README.
try {
  powercfg /change standby-timeout-ac 0 | Out-Null
  powercfg /change hibernate-timeout-ac 0 | Out-Null
  powercfg /change disk-timeout-ac 0 | Out-Null
  Ok "Sleep is off while the laptop is plugged in."
} catch { Warn "Could not change the power settings. The engine still works, but the PC may sleep." }

# Two requests at once, and the model stays in memory between them, so a second
# visitor waits a moment instead of reloading the model.
[Environment]::SetEnvironmentVariable("OLLAMA_NUM_PARALLEL", "2", "User")
[Environment]::SetEnvironmentVariable("OLLAMA_MAX_QUEUE", "16", "User")
[Environment]::SetEnvironmentVariable("OLLAMA_KEEP_ALIVE", "30m", "User")

# ---------------------------------------------------------------- 1. runtime
$ollama = (Get-Command ollama -ErrorAction SilentlyContinue)
if (-not $ollama) {
  Say "Downloading the model runtime (about 700 MB)..."
  $setup = "$Root\OllamaSetup.exe"
  Invoke-WebRequest -Uri "https://ollama.com/download/OllamaSetup.exe" -OutFile $setup
  Say "Installing it quietly. This takes a few minutes."
  Start-Process -FilePath $setup -ArgumentList "/SILENT" -Wait
  $env:Path = "$env:Path;$env:LOCALAPPDATA\Programs\Ollama"
  $ollama = (Get-Command ollama -ErrorAction SilentlyContinue)
  if (-not $ollama) { Warn "The runtime did not install. Reboot and run this again."; exit 1 }
}
Ok "Model runtime ready."

# ---------------------------------------------------------------- 2. service
$running = $false
try { $null = Invoke-WebRequest -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 3 -UseBasicParsing; $running = $true } catch {}
if (-not $running) {
  Say "Starting the runtime in the background."
  Start-Process -FilePath "ollama" -ArgumentList "serve" -WindowStyle Hidden
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Seconds 2
    try { $null = Invoke-WebRequest -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 3 -UseBasicParsing; $running = $true; break } catch {}
  }
}
if (-not $running) { Warn "The runtime is not answering on port 11434."; exit 1 }
Ok "Runtime is answering."

# ---------------------------------------------------------------- 3. model
Say "Pulling the model. The first run downloads about 7.5 GB and can take a while."
Say "Hebrew-first model. If you prefer the uncensored variant, run this installer again with -Model hf.co/mradermacher/Qwen3-14B-abliterated-GGUF:Q4_K_M"
& ollama pull $Model
if ($LASTEXITCODE -ne 0) { Warn "The model download failed. Check the connection and run this again."; exit 1 }
Ok "Model ready."

# ---------------------------------------------------------------- 4. tunnel
$cf = "$Root\cloudflared.exe"
if (-not (Test-Path $cf)) {
  Say "Downloading the tunnel helper..."
  Invoke-WebRequest -Uri "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe" -OutFile $cf
}
Ok "Tunnel helper ready."

# The agent keeps the tunnel alive, re-registers whenever the address changes,
# and restarts everything after a reboot.
$agent = @'
param([string]$Server, [string]$Token, [string]$Root)
$ErrorActionPreference = "Continue"
$cf = "$Root\cloudflared.exe"
$log = "$Root\logs\agent.log"
function Log($m) { Add-Content -Path $log -Value ("{0}  {1}" -f (Get-Date -Format "s"), $m) }

function Register([string]$url) {
  if (-not $url) { return }
  $body = @{ url = $url; token = $Token } | ConvertTo-Json -Compress
  for ($i = 0; $i -lt 5; $i++) {
    try {
      $r = Invoke-WebRequest -Uri "$Server/api/vega/register" -Method Post -Body $body -ContentType "application/json" -TimeoutSec 15 -UseBasicParsing
      if ($r.StatusCode -eq 200) { Log "registered $url"; return }
    } catch { Log ("register failed: " + $_.Exception.Message) }
    Start-Sleep -Seconds 5
  }
}

function EnsureRuntime() {
  try { $null = Invoke-WebRequest -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 3 -UseBasicParsing; return } catch {}
  Log "starting runtime"
  Start-Process -FilePath "ollama" -ArgumentList "serve" -WindowStyle Hidden
  Start-Sleep -Seconds 8
}

while ($true) {
  EnsureRuntime()
  Log "starting tunnel"
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $cf
  $psi.Arguments = "tunnel --url http://127.0.0.1:11434 --no-autoupdate"
  $psi.RedirectStandardError = $true
  $psi.RedirectStandardOutput = $true
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $p = [System.Diagnostics.Process]::Start($psi)

  $registered = $false
  $lastUrl = ""
  $lastBeat = Get-Date
  while (-not $p.HasExited) {
    $line = $p.StandardError.ReadLine()
    if ($null -ne $line -and $line -match "https://[a-z0-9-]+\.trycloudflare\.com") {
      $lastUrl = $Matches[0]
      Log "tunnel $lastUrl"
      Register $lastUrl
      $registered = $true
      $lastBeat = Get-Date
    } else {
      Start-Sleep -Milliseconds 300
    }
    # Re-register every ten minutes so the site recovers on its own after a
    # network drop, a router reboot or a long sleep.
    if ($lastUrl -and ((Get-Date) - $lastBeat).TotalMinutes -ge 10) {
      Register $lastUrl
      $lastBeat = Get-Date
    }
  }
  Log ("tunnel exited (registered=" + $registered + ")")
  Start-Sleep -Seconds 10
}
'@
Set-Content -Path "$Root\vega-agent.ps1" -Value $agent -Encoding UTF8

# ---------------------------------------------------------------- 5. autostart
$action  = New-ScheduledTaskAction -Execute "powershell.exe" `
  -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Root\vega-agent.ps1`" -Server `"$Server`" -Token `"$Token`" -Root `"$Root`""
$trigger = New-ScheduledTaskTrigger -AtLogOn
$set     = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable
Register-ScheduledTask -TaskName "NovaxAI Vega" -Action $action -Trigger $trigger -Settings $set -Force | Out-Null
Ok "It will start by itself every time you sign in to Windows."

Start-ScheduledTask -TaskName "NovaxAI Vega"
Start-Sleep -Seconds 25

$state = $null
try { $state = Invoke-WebRequest -Uri "$Server/api/vega/status" -TimeoutSec 10 -UseBasicParsing | Select-Object -ExpandProperty Content } catch {}
Write-Host ""
if ($state -match '"online":true') {
  Ok "Done. The site now shows Vega as available."
} else {
  Warn "Installed, but the server does not see it online yet."
  Say "Give it a minute, then check again. Log file: $Root\logs\agent.log"
}
Write-Host ""
Say "To remove it later: Uninstall-Vega.bat"
Write-Host ""
