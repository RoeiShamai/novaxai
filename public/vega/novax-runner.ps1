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