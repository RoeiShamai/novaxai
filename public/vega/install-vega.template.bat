@echo off
setlocal
title NovaxAI Vega - setup
echo.
echo   NovaxAI - Vega home engine setup
echo   --------------------------------
echo.
echo   One-time setup. When it finishes you start the engine yourself
echo   by typing:  novax
echo.
set "NOVAX_PS=%TEMP%\novax-vega-install.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$c = Get-Content -LiteralPath '%~f0' -Raw -Encoding UTF8; $i = $c.IndexOf('#' + 'PAYLOAD-START'); if ($i -lt 0) { exit 9 }; $b = $c.Substring($i); $b = $b.Substring($b.IndexOf([char]10) + 1); Set-Content -LiteralPath '%NOVAX_PS%' -Value $b -Encoding UTF8"
if errorlevel 1 (
  echo   Could not prepare the setup. Right-click this file, choose Properties,
  echo   tick Unblock, then run it again.
  echo.
  pause
  exit /b 1
)
echo   A Windows permission prompt will appear. Approve it.
echo   A second, elevated window then opens and does all the work.
echo   This first window waits for it. Do not close either one.
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%NOVAX_PS%"
echo.
pause
exit /b
#PAYLOAD-START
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

# Windows PowerShell 5.1 turns anything a native tool writes to stderr into a
# terminating error while the preference is Stop, and tools like schtasks say
# "not found" on stderr as a normal answer. These two helpers run a tool with
# that preference lowered and hand back its exit code or its text.
function Invoke-Native([string]$Exe, [string[]]$Arguments) {
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    & $Exe @Arguments 2>&1 | Out-Null
    if ($null -eq $LASTEXITCODE) { return 0 }
    return $LASTEXITCODE
  } catch { return -1 } finally { $ErrorActionPreference = $prev }
}
function Get-Native([string]$Exe, [string[]]$Arguments) {
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { return (& $Exe @Arguments 2>&1 | Out-String) } catch { return "" } finally { $ErrorActionPreference = $prev }
}

if (-not $Token) {
  Warn "No setup token was supplied. Ask for a fresh setup link."
  exit 1
}

$me = $PSCommandPath
if (-not $me) { $me = $MyInvocation.MyCommand.Path }
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  Say "Asking Windows for permission..."
  try {
    Start-Process -FilePath "powershell.exe" -Verb RunAs -Wait -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File "{0}"' -f $me)
    Say "The setup window has closed. Anything it printed is in the log file."
  } catch {
    Warn "Permission was not given, so the setup stopped. Run it again and approve the prompt."
  }
  exit 0
}

New-Item -ItemType Directory -Force -Path $Root | Out-Null
New-Item -ItemType Directory -Force -Path "$Root\logs" | Out-Null
$logFile = "$Root\logs\install.log"

# Anything that stops the setup leaves a readable reason on screen and in the
# log, and the window stays open instead of vanishing with the error.
trap {
  try { Stop-Transcript | Out-Null } catch {}
  Write-Host ""
  Write-Host "  Setup stopped." -ForegroundColor Red
  Write-Host ("  " + $_.Exception.Message) -ForegroundColor Red
  try { Add-Content -Path $logFile -Value ("STOPPED: " + $_.Exception.Message) } catch {}
  Write-Host ("  The full log is in " + $logFile) -ForegroundColor Yellow
  Read-Host "  Press Enter to close"
  exit 1
}
try { Start-Transcript -Path $logFile -Append | Out-Null } catch {}

# Every program this setup downloads is taken from the vendor's own address and
# then checked: the download must come from an address we accept, and the file
# must carry a valid code signature from that vendor. Anything else stops the
# setup instead of running an unknown program.
function Save-Vendor([string]$Url, [string]$Out, [string]$Vendor) {
  # curl ships with Windows 10 and 11 and writes straight to disk. Windows
  # PowerShell's own download keeps the whole file in memory, which cannot hold
  # a two gigabyte installer.
  $curl = Join-Path $env:SystemRoot "System32\curl.exe"
  if (-not (Test-Path $curl)) { $curl = "curl.exe" }
  $okHosts = @("ollama.com", "www.ollama.com", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com")

  # where does this address really lead? headers only, no body.
  $head = ""
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { $head = (& $curl -sIL -o NUL -w "%{url_effective}" $Url 2>$null | Out-String).Trim() } catch { $head = "" }
  $ErrorActionPreference = $prev
  $final = ""
  try { $final = ([Uri]$head).Host } catch { $final = "" }
  if ($okHosts -notcontains $final) { throw ("Download came from an address we do not accept: " + $final) }

  Say ("Downloading " + [IO.Path]::GetFileName($Out) + " ...")
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { & $curl -L --fail --silent --show-error --retry 2 -o $Out $Url 2>$null } catch { }
  $code = $LASTEXITCODE
  $ErrorActionPreference = $prev
  if ($code -ne 0 -or -not (Test-Path $Out)) { throw ("The download did not finish (" + $code + "). Check the connection and run this again.") }

  Unblock-File -Path $Out -ErrorAction SilentlyContinue
  $sig = Get-AuthenticodeSignature -FilePath $Out
  if ($sig.Status -ne "Valid") { throw ("The downloaded program is not properly signed (" + $sig.Status + ").") }
  if ($sig.SignerCertificate.Subject -notmatch $Vendor) { throw ("The downloaded program is signed by someone else: " + $sig.SignerCertificate.Subject) }
  Ok ("Checked: " + $Vendor + " signed this file.")
}

# ------------------------------------------------------- 0. remove the old setup
# An earlier version started itself at sign-in. It must not stay behind.
try {
[void](Invoke-Native "schtasks" @("/end", "/tn", "NovaxAI Vega"))
[void](Invoke-Native "schtasks" @("/delete", "/tn", "NovaxAI Vega", "/f"))
Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine -like "*$Root\vega-agent.ps1*" } |
  ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }
Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like "cloudflared*" } | Stop-Process -Force -ErrorAction SilentlyContinue
[void](Invoke-Native "powercfg" @("/change", "standby-timeout-ac", "30"))
} catch { }
Ok "Old automatic start removed. Nothing will run by itself."

# ---------------------------------------------------------------- 1. runtime
function Find-Ollama {
  $c = Get-Command ollama -ErrorAction SilentlyContinue
  if ($c -and $c.Source) { return $c.Source }
  foreach ($p in @("$env:LOCALAPPDATA\Programs\Ollama\ollama.exe", "$env:ProgramFiles\Ollama\ollama.exe")) {
    if (Test-Path $p) { return $p }
  }
  return ""
}
$ollamaExe = Find-Ollama
if (-not $ollamaExe) {
  Say "Downloading the model runtime (about 2 GB). This is the long part."
  $setup = "$Root\OllamaSetup.exe"
  if ((Test-Path $setup) -and ((Get-Item $setup).Length -lt 50MB)) { Remove-Item $setup -Force -ErrorAction SilentlyContinue }
  if (-not (Test-Path $setup)) { Save-Vendor "https://ollama.com/download/OllamaSetup.exe" $setup "Ollama" }
  Say "Installing it. If a window with an Install button appears, click Install."
  # The setup hands off to the Ollama tray app and can stay alive with it, so we
  # never wait on the setup process itself. We wait for the runtime to appear on
  # disk instead, which is what we actually need.
  try { Start-Process -FilePath $setup -ArgumentList "/SILENT" | Out-Null } catch { Add-Content -Path "$Root\logs\install.log" -Value ("setup start failed: " + $_.Exception.Message) }
  $deadline = (Get-Date).AddMinutes(15)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 5
    $ollamaExe = Find-Ollama
    if ($ollamaExe) { break }
  }
}
if (-not $ollamaExe) { Warn "The runtime did not install. Reboot and run this again."; exit 1 }
Ok "Model runtime ready."

# ---------------------------------------------------------------- 2. service
$running = $false
try { $null = Invoke-WebRequest -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 3 -UseBasicParsing; $running = $true } catch {}
if (-not $running) {
  Say "Starting the runtime for the first check."
  try { Start-Process -FilePath $ollamaExe -ArgumentList "serve" -WindowStyle Hidden } catch { }
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Seconds 2
    try { $null = Invoke-WebRequest -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 3 -UseBasicParsing; $running = $true; break } catch {}
  }
}
if (-not $running) { Warn "The runtime is not answering on port 11434."; exit 1 }
Ok "Runtime is answering."

# ---------------------------------------------------------------- 3. model
# The model must actually load, not only download. A model the runtime cannot
# load would leave the site with a dead engine, so this checks it with a real
# answer and falls back to a compatible one if it does not work.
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
$ErrorActionPreference = "Continue"
& $ollamaExe pull $primary
$pullCode = $LASTEXITCODE
$ErrorActionPreference = "Stop"
if ($pullCode -eq 0 -and (Test-Model $primary)) {
  $model = $primary
  Ok "Engine model ready."
} else {
  Warn "The preferred model did not load on this machine. Trying a compatible one."
}
if (-not $model) {
  foreach ($cand in $fallbacks) {
    Say "Downloading a compatible model..."
    $ErrorActionPreference = "Continue"
    & $ollamaExe pull $cand
    $candCode = $LASTEXITCODE
    $ErrorActionPreference = "Stop"
    if ($candCode -eq 0 -and (Test-Model $cand)) { $model = $cand; Ok "Engine model ready."; break }
  }
}
if (-not $model) {
  Warn "No model could be loaded. Details are in $Root\logs\install.log"
  exit 1
}

# ---------------------------------------------------------------- 4. proxy
# The tunnel must never expose the runtime itself: anyone with the address
# could then pull or delete models. This gate answers only the chat endpoint,
# and only for callers that present the setup key.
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
Log ("gate listening on " + $Port)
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

# The gate listens on a local port without asking for permission every run.
$acl = Get-Native "netsh" @("http", "show", "urlacl", "url=http://localhost:11500/")
if ($acl -notmatch "11500") {
  [void](Invoke-Native "netsh" @("http", "add", "urlacl", "url=http://localhost:11500/", "user=$env:USERNAME"))
}
Ok "Private gate ready."

# ---------------------------------------------------------------- 5. tunnel helper
$cf = "$Root\cloudflared.exe"
if (Test-Path $cf) {
  $old = Get-AuthenticodeSignature -FilePath $cf
  if ($old.Status -ne "Valid" -or $old.SignerCertificate.Subject -notmatch "Cloudflare") { Remove-Item $cf -Force -ErrorAction SilentlyContinue }
}
if (-not (Test-Path $cf)) {
  Say "Downloading the tunnel helper (about 56 MB)..."
  Save-Vendor "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe" $cf "Cloudflare"
}
Ok "Tunnel helper ready."

# ---------------------------------------------------------------- 6. the novax command
$runner = @'
param([string]$Action = "start")
$ErrorActionPreference = "Continue"
$Root = "$env:LOCALAPPDATA\NovaxAI"
$cfgPath = "$Root\config.json"
if (-not (Test-Path $cfgPath)) { Write-Host "  Not set up yet. Run the setup file again." -ForegroundColor Yellow; exit 1 }
$cfg = Get-Content -Raw -Path $cfgPath | ConvertFrom-Json
$Server = $cfg.server
$Token  = $cfg.token
$Model  = $cfg.model
$cf = "$Root\cloudflared.exe"
$proxyScript = "$Root\vega-proxy.ps1"
$log = "$Root\logs\novax.log"
$me = $PID
function Log($m) { try { Add-Content -Path $log -Value ("{0}  {1}" -f (Get-Date -Format "s"), $m) } catch {} }
function Say($m) { Write-Host "  $m" -ForegroundColor Gray }
function Ok($m) { Write-Host "  $m" -ForegroundColor Green }
function Warn($m) { Write-Host "  $m" -ForegroundColor Yellow }

function Get-Ours {
  Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'cloudflared.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessId -ne $me -and $_.CommandLine -and (
      $_.CommandLine -like "*$Root\vega-proxy.ps1*" -or
      $_.CommandLine -like "*$Root\cloudflared.exe*" -or
      $_.CommandLine -like "*$Root\novax.ps1*") }
}

function ProxyUp {
  try { $r = Invoke-WebRequest -Uri "http://localhost:11500/v1/models" -Headers @{ Authorization = ("Bearer " + $Token) } -TimeoutSec 3 -UseBasicParsing; return ($r.StatusCode -eq 200) } catch { return $false }
}

function Stop-Everything {
  Get-Ours | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }
  Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like "ollama*" -or $_.ProcessName -like "cloudflared*" } | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1
}

function Register([string]$url) {
  if (-not $url) { return }
  $body = @{ url = $url; token = $Token; model = $Model; key = $Token } | ConvertTo-Json -Compress
  for ($i = 0; $i -lt 5; $i++) {
    try {
      $r = Invoke-WebRequest -Uri "$Server/api/vega/register" -Method Post -Body $body -ContentType "application/json" -TimeoutSec 15 -UseBasicParsing
      if ($r.StatusCode -eq 200) { Log "registered $url"; return $true }
    } catch { Log ("register failed: " + $_.Exception.Message) }
    Start-Sleep -Seconds 5
  }
  return $false
}

function EnsureRuntime {
  try { $null = Invoke-WebRequest -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 3 -UseBasicParsing; return } catch {}
  Log "starting runtime"
  $exe = "ollama"
  $found = Get-Command ollama -ErrorAction SilentlyContinue
  if (-not $found) {
    $cand = "$env:LOCALAPPDATA\Programs\Ollama\ollama.exe"
    if (Test-Path $cand) { $exe = $cand }
  }
  try { Start-Process -FilePath $exe -ArgumentList "serve" -WindowStyle Hidden } catch { Log ("cannot start runtime: " + $_.Exception.Message) }
  Start-Sleep -Seconds 8
}

function EnsureProxy {
  if (ProxyUp) { return }
  Log "starting gate"
  Start-Process -FilePath "powershell.exe" -ArgumentList ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -Key "{1}"' -f $proxyScript, $Token) -WindowStyle Hidden
  Start-Sleep -Seconds 3
}

if ($Action -match "^(stop|off)$") {
  Stop-Everything
  Ok "Vega stopped. The site falls back to its other engine until you run novax again."
  exit 0
}

if ($Action -match "^(status|state)$") {
  $rt = $false
  try { $null = Invoke-WebRequest -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 3 -UseBasicParsing; $rt = $true } catch {}
  $tun = @(Get-Ours | Where-Object { $_.CommandLine -and $_.CommandLine -like "*cloudflared*" }).Count -gt 0
  if ($rt) { Ok "Model runtime: up" } else { Warn "Model runtime: not answering" }
  if (ProxyUp) { Ok "Local gate: up" } else { Warn "Local gate: not answering" }
  if ($tun) { Ok "Tunnel: running" } else { Warn "Tunnel: not running" }
  if ($ProxyUp -and $tun) { Ok "Vega looks healthy." } else { Say "Type novax to start it." }
  exit 0
}

# Only another running copy of this same script counts as "already running".
# The gate process on its own is not enough: a crash can leave the gate up with
# no tunnel behind it, and that must not block a fresh start.
$others = @(Get-Ours | Where-Object { $_.CommandLine -and $_.CommandLine -like "*$Root\novax.ps1*" })
if ($others.Count -gt 0) {
  Ok "Vega is already running in another window."
  exit 0
}

Add-Type -Namespace Novax -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);' | Out-Null
$ES_CONTINUOUS = [uint32]2147483648
$ES_SYSTEM_REQUIRED = [uint32]1
[void][Novax.Power]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED)

Write-Host ""
Say "Starting Vega. The first answer can take a few seconds while the model loads."
Say ("Log file: " + $log)
EnsureRuntime
Ok "Model runtime is up."
EnsureProxy
Ok "Local gate is up."

try {
  while ($true) {
    EnsureRuntime
    EnsureProxy
    Log "starting tunnel"
    if (-not (Test-Path $cf)) {
      Warn ("The tunnel helper is missing: " + $cf)
      Warn "Run the setup file again; nothing else needs to be redone."
      exit 1
    }
    Say "Opening the tunnel to the site..."
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $cf
    # The gate is a Windows HttpListener that only answers when the Host header
    # matches its own prefix. Cloudflare forwards the public hostname by default,
    # so the gate answered every request with 400 Bad Request and the site fell
    # back to its cloud engine. Pinning the Host header fixes that.
    $psi.Arguments = "tunnel --url http://localhost:11500 --http-host-header localhost:11500 --no-autoupdate"
    $psi.RedirectStandardError = $true
    $psi.RedirectStandardOutput = $false
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $p = [System.Diagnostics.Process]::Start($psi)
    $lastUrl = ""
    $lastBeat = Get-Date
    $announced = $false
    $started = Get-Date
    $beat = Get-Date
    $tail = @()
    # One read at a time: a new ReadLineAsync on a stream that already has a
    # pending read throws "The stream is currently in use by a previous
    # operation". So the pending read is started once and reused.
    $pending = $p.StandardError.ReadLineAsync()
    while (-not $p.HasExited) {
      if ($null -ne $pending) {
        if ($pending.Wait(1000)) {
          $line = $null
          try { $line = $pending.Result } catch { $line = $null }
          $pending = $null
          if ($null -ne $line -and $line -match "https://[a-z0-9-]+\.trycloudflare\.com") {
            $lastUrl = $Matches[0]
            Log "tunnel $lastUrl"
            if (Register $lastUrl) {
              if (-not $announced) {
                Write-Host ""
                Ok "Connected. The site is now using this machine."
                Say "Leave this window open while you use it."
                Say "To stop it: type  novax stop"
                Write-Host ""
                $announced = $true
              }
            }
            $lastBeat = Get-Date
          }
          if ($null -ne $line) {
            $tail += $line
            if ($tail.Count -gt 6) { $tail = $tail[($tail.Count - 6)..($tail.Count - 1)] }
            if (-not $lastUrl -and $line.Trim()) { Say $line.Trim() }
            try { $pending = $p.StandardError.ReadLineAsync() } catch { $pending = $null }
          }
        }
      } else {
        Start-Sleep -Milliseconds 400
      }
      # never sit silent: a heartbeat while connecting, and a restart if the
      # tunnel never gets an address, so a stuck state is visible and recovers
      if (((Get-Date) - $beat).TotalSeconds -ge 15) {
        $beat = Get-Date
        if (-not $lastUrl) { Say ("Still connecting... " + [int]((Get-Date) - $started).TotalSeconds + " seconds") }
      }
      if (-not $lastUrl -and ((Get-Date) - $started).TotalSeconds -ge 75) {
        Warn "The tunnel did not connect. Restarting it."
        try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch {}
        break
      }
      if ($lastUrl -and ((Get-Date) - $lastBeat).TotalMinutes -ge 10) {
        Register $lastUrl
        $lastBeat = Get-Date
      }
      if (-not (ProxyUp)) { EnsureProxy }
      [void][Novax.Power]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED)
    }
    Log "tunnel exited"
    if (-not $announced) {
      Warn "The tunnel stopped before it connected. Last lines:"
      foreach ($t in $tail) { Say $t }
    }
    Start-Sleep -Seconds 5
  }
} finally {
  [void][Novax.Power]::SetThreadExecutionState($ES_CONTINUOUS)
  Log "runner stopped"
}
'@
Set-Content -Path "$Root\novax.ps1" -Value $runner -Encoding UTF8

$cfg = @{ server = $Server; token = $Token; model = $model } | ConvertTo-Json
Set-Content -Path "$Root\config.json" -Value $cfg -Encoding UTF8

$cmd = "@echo off`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%LOCALAPPDATA%\NovaxAI\novax.ps1`" %*`r`n"
$placed = $false
$winApps = Join-Path $env:LOCALAPPDATA "Microsoft\WindowsApps"
if ((Test-Path $winApps) -and (($env:Path -split ';') -contains $winApps)) {
  try { Set-Content -Path (Join-Path $winApps "novax.cmd") -Value $cmd -Encoding ASCII; $placed = $true } catch { $placed = $false }
}
if (-not $placed) {
  $bin = "$Root\bin"
  New-Item -ItemType Directory -Force -Path $bin | Out-Null
  Set-Content -Path (Join-Path $bin "novax.cmd") -Value $cmd -Encoding ASCII
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if ($userPath -notlike "*$bin*") {
    [Environment]::SetEnvironmentVariable("Path", ($userPath.TrimEnd(';') + ";" + $bin), "User")
  }
}
$cmdPath = if ($placed) { Join-Path $winApps "novax.cmd" } else { Join-Path "$Root\bin" "novax.cmd" }

$uninstall = @'
@echo off
title NovaxAI Vega - remove
echo.
echo   Removing the NovaxAI home engine...
echo.
schtasks /end /tn "NovaxAI Vega" >nul 2>&1
schtasks /delete /tn "NovaxAI Vega" /f >nul 2>&1
taskkill /f /im cloudflared.exe >nul 2>&1
del /q "%LOCALAPPDATA%\Microsoft\WindowsApps\novax.cmd" >nul 2>&1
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

Write-Host ""
Ok "Setup finished."
Say "Stopping the runtime for now. It starts again when you type novax."
Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like "ollama*" } | Stop-Process -Force -ErrorAction SilentlyContinue
Say "Nothing runs by itself. To start the engine, open a new Command Prompt"
Say "(press the Windows key, type cmd, press Enter) and type:"
Write-Host ""
Write-Host "     novax" -ForegroundColor White
Write-Host ""
Say "To stop it:  novax stop"
Say "To remove it later: $unPath"
Write-Host ""
try { Stop-Transcript | Out-Null } catch {}
