@echo off
setlocal
title NovaxAI Vega
echo.
echo   NovaxAI - Vega home engine
echo   --------------------------
echo.
echo   Preparing the installer. This takes a few seconds.
echo.
set "NOVAX_PS=%TEMP%\novax-vega-install.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$c = Get-Content -LiteralPath '%~f0' -Raw -Encoding UTF8; $i = $c.IndexOf('#PSSTART'); if ($i -lt 0) { exit 9 }; Set-Content -LiteralPath '%NOVAX_PS%' -Value $c.Substring($i + 8) -Encoding UTF8"
if errorlevel 1 (
  echo   Could not prepare the installer. Right-click this file, choose Properties,
  echo   tick Unblock, then run it again.
  echo.
  pause
  exit /b 1
)
echo   A Windows permission prompt will appear. Approve it.
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%NOVAX_PS%"
echo.
pause
exit /b
#PSSTART
param(
  [string]$Server = "https://novaxai-c7ak.onrender.com",
  [string]$Token  = "__VEGA_TOKEN__",
  [string]$Root   = "$env:LOCALAPPDATA\NovaxAI"
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Say($msg) { Write-Host "  $msg" -ForegroundColor Gray }
function Ok($msg)  { Write-Host "  $msg" -ForegroundColor Green }
function Warn($msg){ Write-Host "  $msg" -ForegroundColor Yellow }

if (-not $Token) {
  Warn "No setup token was supplied. Ask for a fresh installer link."
  Read-Host "  Press Enter to close"
  exit 1
}

$me = $PSCommandPath
if (-not $me) { $me = $MyInvocation.MyCommand.Path }
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  Say "Asking Windows for permission..."
  try {
    Start-Process -FilePath "powershell.exe" -Verb RunAs -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File "{0}"' -f $me)
  } catch {
    Warn "Permission was not given, so the setup stopped. Run it again and approve the prompt."
    Read-Host "  Press Enter to close"
  }
  exit 0
}

New-Item -ItemType Directory -Force -Path $Root | Out-Null
New-Item -ItemType Directory -Force -Path "$Root\logs" | Out-Null

# ------------------------------------------------------- 0. stay awake
# A home engine is only useful while the machine is running, so while it is
# plugged in we stop Windows from sleeping. The undo line is in the README.
try {
  powercfg /change standby-timeout-ac 0 | Out-Null
  powercfg /change hibernate-timeout-ac 0 | Out-Null
  powercfg /change disk-timeout-ac 0 | Out-Null
  Ok "Sleep is off while the machine is plugged in."
} catch { Warn "Could not change the power settings. The engine still works, but the PC may sleep." }

# Two requests at once, and the model stays in memory between them.
[Environment]::SetEnvironmentVariable("OLLAMA_NUM_PARALLEL", "2", "User")
[Environment]::SetEnvironmentVariable("OLLAMA_MAX_QUEUE", "16", "User")
[Environment]::SetEnvironmentVariable("OLLAMA_KEEP_ALIVE", "30m", "User")

# ---------------------------------------------------------------- 1. runtime
$ollama = (Get-Command ollama -ErrorAction SilentlyContinue)
if (-not $ollama) {
  Say "Downloading the model runtime (about 700 MB)..."
  $setup = "$Root\OllamaSetup.exe"
  Invoke-WebRequest -Uri "https://ollama.com/download/OllamaSetup.exe" -OutFile $setup
  Say "Installing it. If a window with an Install button appears, click Install."
  Start-Process -FilePath $setup -ArgumentList "/SILENT" -Wait
  $env:Path = "$env:Path;$env:LOCALAPPDATA\Programs\Ollama"
  $ollama = (Get-Command ollama -ErrorAction SilentlyContinue)
  if (-not $ollama) { Warn "The runtime did not install. Reboot and run this again."; Read-Host "  Press Enter to close"; exit 1 }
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
if (-not $running) { Warn "The runtime is not answering on port 11434."; Read-Host "  Press Enter to close"; exit 1 }
Ok "Runtime is answering."

# ---------------------------------------------------------------- 3. model
# The model must actually load, not only download. A model that the runtime
# cannot load would leave the site with a dead engine, so after the download
# this checks it with a real answer and falls back if it does not work.
function Test-Model([string]$name) {
  $payload = @{ model = $name; stream = $false; messages = @(@{ role = "user"; content = "Say OK" }); options = @{ num_predict = 8 } } | ConvertTo-Json -Depth 6 -Compress
  try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:11434/api/chat" -Method Post -Body ([Text.Encoding]::UTF8.GetBytes($payload)) -ContentType "application/json" -TimeoutSec 300 -UseBasicParsing
    if ($r.StatusCode -eq 200) { return $true }
    Add-Content -Path "$Root\logs\install.log" -Value ("smoke " + $name + " status " + $r.StatusCode)
  } catch {
    Add-Content -Path "$Root\logs\install.log" -Value ("smoke " + $name + " failed: " + $_.Exception.Message)
  }
  return $false
}

$primary   = "hf.co/dicta-il/DictaLM-3.0-Nemotron-12B-Instruct-GGUF:Q4_K_M"
$fallbacks = @("aya-expanse:8b", "qwen2.5:7b-instruct")
$model = $null

Say "Downloading the engine model. The first run pulls about 7.5 GB and can take a while."
& ollama pull $primary
if ($LASTEXITCODE -eq 0 -and (Test-Model $primary)) {
  $model = $primary
  Ok "Engine model ready."
} else {
  Warn "The preferred model did not load on this machine. Trying a compatible one."
}

if (-not $model) {
  foreach ($cand in $fallbacks) {
    Say "Downloading a compatible model ($cand)..."
    & ollama pull $cand
    if ($LASTEXITCODE -eq 0 -and (Test-Model $cand)) { $model = $cand; Ok "Engine model ready."; break }
  }
}
if (-not $model) {
  Warn "No model could be loaded. Details are in $Root\logs\install.log"
  Read-Host "  Press Enter to close"
  exit 1
}
Set-Content -Path "$Root\model.txt" -Value $model -Encoding UTF8

# ---------------------------------------------------------------- 4. proxy
# The tunnel must never expose the runtime itself: anyone with the address
# could then pull or delete models. This small gate answers only the chat
# endpoint, and only for callers that present the setup key.
$proxy = @'
param([string]$Key, [int]$Port = 11500, [string]$Upstream = "http://127.0.0.1:11434", [string]$LogPath = "$env:LOCALAPPDATA\NovaxAI\logs\proxy.log")
$ErrorActionPreference = "Continue"
Add-Type -AssemblyName System.Net.Http | Out-Null
function Log($m) { try { Add-Content -Path $LogPath -Value ("{0}  {1}" -f (Get-Date -Format "s"), $m) } catch {} }

$handler = {
  param($ctx, $Upstream, $Key, $LogPath)
  $req = $ctx.Request
  $res = $ctx.Response
  function Write-Json($res, $code, $text) {
    $bytes = [Text.Encoding]::UTF8.GetBytes($text)
    $res.StatusCode = $code
    $res.ContentType = "application/json"
    $res.ContentLength64 = $bytes.Length
    $res.OutputStream.Write($bytes, 0, $bytes.Length)
    $res.Close()
  }
  try {
    if ($req.HttpMethod -eq "OPTIONS") { $res.StatusCode = 204; $res.Close(); return }
    $auth = [string]$req.Headers["Authorization"]
    if ($auth -ne ("Bearer " + $Key)) {
      Add-Content -Path $LogPath -Value ("{0}  rejected {1} {2}" -f (Get-Date -Format "s"), $req.HttpMethod, $req.Url.AbsolutePath)
      Write-Json $res 401 '{"error":{"message":"unauthorized"}}'
      return
    }
    $path = $req.Url.AbsolutePath
    if ($path -eq "/v1/models") {
      Write-Json $res 200 '{"object":"list","data":[{"id":"local","object":"model","owned_by":"novaxai"}]}'
      return
    }
    if ($path -eq "/v1/chat/completions" -and $req.HttpMethod -eq "POST") {
      $reader = New-Object IO.StreamReader($req.InputStream, [Text.Encoding]::UTF8)
      $body = $reader.ReadToEnd()
      $reader.Close()
      $client = New-Object System.Net.Http.HttpClient
      $client.Timeout = [TimeSpan]::FromMinutes(10)
      $msg = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Post, ($Upstream + "/v1/chat/completions"))
      $msg.Content = New-Object System.Net.Http.StringContent($body, [Text.Encoding]::UTF8, "application/json")
      $resp = $client.SendAsync($msg, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).Result
      $res.StatusCode = [int]$resp.StatusCode
      $res.ContentType = "text/event-stream"
      $res.SendChunked = $true
      $stream = $resp.Content.ReadAsStreamAsync().Result
      $buf = New-Object byte[] 8192
      while (($n = $stream.Read($buf, 0, $buf.Length)) -gt 0) {
        $res.OutputStream.Write($buf, 0, $n)
        $res.OutputStream.Flush()
      }
      $stream.Close()
      $client.Dispose()
      $res.Close()
      return
    }
    Write-Json $res 404 '{"error":{"message":"not found"}}'
  } catch {
    try { Add-Content -Path $LogPath -Value ("{0}  error {1}" -f (Get-Date -Format "s"), $_.Exception.Message) } catch {}
    try { $res.StatusCode = 502; $res.Close() } catch {}
  }
}

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
try { $listener.Start() } catch { Log ("cannot listen: " + $_.Exception.Message); exit 1 }
Log ("proxy listening on " + $Port)
$pool = [runspacefactory]::CreateRunspacePool(1, 6)
$pool.Open()
while ($listener.IsListening) {
  try { $ctx = $listener.GetContext() } catch { break }
  $ps = [powershell]::Create()
  $ps.RunspacePool = $pool
  $null = $ps.AddScript($handler.ToString()).AddArgument($ctx).AddArgument($Upstream).AddArgument($Key).AddArgument($LogPath)
  $null = $ps.BeginInvoke()
}
'@
Set-Content -Path "$Root\vega-proxy.ps1" -Value $proxy -Encoding UTF8
Ok "Private gate ready."

# ---------------------------------------------------------------- 5. tunnel + agent
$cf = "$Root\cloudflared.exe"
if (-not (Test-Path $cf)) {
  Say "Downloading the tunnel helper..."
  Invoke-WebRequest -Uri "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe" -OutFile $cf
}
Ok "Tunnel helper ready."

$agent = @'
param([string]$Server, [string]$Token, [string]$Root)
$ErrorActionPreference = "Continue"
$cf = "$Root\cloudflared.exe"
$proxyScript = "$Root\vega-proxy.ps1"
$modelFile = "$Root\model.txt"
$log = "$Root\logs\agent.log"
function Log($m) { try { Add-Content -Path $log -Value ("{0}  {1}" -f (Get-Date -Format "s"), $m) } catch {} }

function Get-Model { if (Test-Path $modelFile) { return (Get-Content -Raw $modelFile).Trim() } return "" }

function Register([string]$url) {
  if (-not $url) { return }
  $body = @{ url = $url; token = $Token; model = (Get-Model); key = $Token } | ConvertTo-Json -Compress
  for ($i = 0; $i -lt 5; $i++) {
    try {
      $r = Invoke-WebRequest -Uri "$Server/api/vega/register" -Method Post -Body $body -ContentType "application/json" -TimeoutSec 15 -UseBasicParsing
      if ($r.StatusCode -eq 200) { Log "registered $url"; return }
    } catch { Log ("register failed: " + $_.Exception.Message) }
    Start-Sleep -Seconds 5
  }
}

function EnsureRuntime {
  try { $null = Invoke-WebRequest -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 3 -UseBasicParsing; return } catch {}
  Log "starting runtime"
  Start-Process -FilePath "ollama" -ArgumentList "serve" -WindowStyle Hidden
  Start-Sleep -Seconds 8
}

function ProxyUp {
  try { $r = Invoke-WebRequest -Uri "http://localhost:11500/v1/models" -Headers @{ Authorization = ("Bearer " + $Token) } -TimeoutSec 3 -UseBasicParsing; return ($r.StatusCode -eq 200) } catch { return $false }
}

function EnsureProxy {
  if (ProxyUp) { return }
  Log "starting gate"
  Start-Process -FilePath "powershell.exe" -ArgumentList ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -Key "{1}"' -f $proxyScript, $Token) -WindowStyle Hidden
  Start-Sleep -Seconds 3
}

while ($true) {
  EnsureRuntime
  EnsureProxy
  Log "starting tunnel"
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $cf
  $psi.Arguments = "tunnel --url http://localhost:11500 --no-autoupdate"
  $psi.RedirectStandardError = $true
  $psi.RedirectStandardOutput = $true
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $p = [System.Diagnostics.Process]::Start($psi)

  $lastUrl = ""
  $lastBeat = Get-Date
  while (-not $p.HasExited) {
    $task = $p.StandardError.ReadLineAsync()
    if ($task.Wait(2000)) {
      $line = $task.Result
      if ($null -ne $line -and $line -match "https://[a-z0-9-]+\.trycloudflare\.com") {
        $lastUrl = $Matches[0]
        Log "tunnel $lastUrl"
        Register $lastUrl
        $lastBeat = Get-Date
      }
    }
    # Re-register every ten minutes so the site recovers on its own after a
    # network drop, a router reboot or a long sleep.
    if ($lastUrl -and ((Get-Date) - $lastBeat).TotalMinutes -ge 10) {
      Register $lastUrl
      $lastBeat = Get-Date
    }
    if (-not (ProxyUp)) { EnsureProxy }
  }
  Log "tunnel exited"
  Start-Sleep -Seconds 10
}
'@
Set-Content -Path "$Root\vega-agent.ps1" -Value $agent -Encoding UTF8

$uninstall = @'
@echo off
title NovaxAI Vega - remove
echo.
echo   Removing the NovaxAI home engine...
echo.
schtasks /end /tn "NovaxAI Vega" >nul 2>&1
schtasks /delete /tn "NovaxAI Vega" /f >nul 2>&1
taskkill /f /im cloudflared.exe >nul 2>&1
powercfg /change standby-timeout-ac 30 >nul 2>&1
rmdir /s /q "%LOCALAPPDATA%\NovaxAI" >nul 2>&1
echo   Done. The model runtime stays installed; remove it from Apps if you want.
echo.
pause
'@
$desk = [Environment]::GetFolderPath("Desktop")
$unPath = "$Root\Uninstall-Vega.bat"
if ($desk -and (Test-Path $desk)) { $unPath = Join-Path $desk "Uninstall-Vega.bat" }
Set-Content -Path $unPath -Value $uninstall -Encoding ASCII
Set-Content -Path "$Root\Uninstall-Vega.bat" -Value $uninstall -Encoding ASCII

# ---------------------------------------------------------------- 6. autostart
$action  = New-ScheduledTaskAction -Execute "powershell.exe" `
  -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Root\vega-agent.ps1`" -Server `"$Server`" -Token `"$Token`" -Root `"$Root`""
$trigger = New-ScheduledTaskTrigger -AtLogOn
$set     = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable
Register-ScheduledTask -TaskName "NovaxAI Vega" -Action $action -Trigger $trigger -Settings $set -Force | Out-Null
Ok "It will start by itself every time you sign in to Windows."

Start-ScheduledTask -TaskName "NovaxAI Vega"
Say "Waiting for the server to see the machine..."
$online = $false
for ($i = 0; $i -lt 12; $i++) {
  Start-Sleep -Seconds 10
  try {
    $s = Invoke-WebRequest -Uri "$Server/api/vega/status" -TimeoutSec 10 -UseBasicParsing | Select-Object -ExpandProperty Content
    if ($s -match '"online":true') { $online = $true; break }
  } catch {}
}
Write-Host ""
if ($online) {
  Ok "Done. The site is now using this machine."
} else {
  Warn "Installed, but the server does not see the machine online yet."
  Say "Give it a minute, then open the site. Log file: $Root\logs\agent.log"
}
Write-Host ""
Say "To remove it later: $unPath"
Write-Host ""
