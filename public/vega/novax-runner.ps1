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
$statePath = "$Root\state.json"
$me = $PID
$script:tunnelUrl = ""
function Log($m) { try { Add-Content -Path $log -Value ("{0}  {1}" -f (Get-Date -Format "s"), $m) } catch {} }
function Say($m) { Write-Host "  $m" -ForegroundColor Gray }
function Ok($m) { Write-Host "  $m" -ForegroundColor Green }
function Warn($m) { Write-Host "  $m" -ForegroundColor Yellow }

# The runner can now live without a window, so the console is not the place to
# look for its state. state.json is written at every stage and read by
# "novax status" and by the short window that starts it.
function Save-State([string]$phase, [string]$message) {
  if ($phase) { $script:phase = $phase }
  $o = [ordered]@{
    phase = $phase
    message = $message
    pid = $PID
    at = (Get-Date).ToString("s")
    tunnel = $script:tunnelUrl
  }
  try {
    $o | ConvertTo-Json -Compress | Set-Content -Path $statePath -Encoding UTF8
  } catch {}
}

function Get-State {
  if (-not (Test-Path $statePath)) { return $null }
  try { return (Get-Content -Raw -Path $statePath | ConvertFrom-Json) } catch { return $null }
}

function Get-StateAge {
  $st = Get-State
  if (-not $st -or -not $st.at) { return $null }
  try { return ((Get-Date) - [datetime]::ParseExact($st.at, "s", $null)).TotalSeconds } catch { return $null }
}

# A pid in state.json is not proof of life: the process can be gone, or frozen
# by sleep and left behind. The heartbeat decides, and every caller asks here so
# "novax status" and "novax" can never disagree.
function Get-AlivePid {
  $st = Get-State
  if (-not $st -or -not $st.pid) { return $null }
  if ($st.phase -eq "stopped" -or $st.phase -eq "error") { return $null }
  if (-not (Get-Process -Id $st.pid -ErrorAction SilentlyContinue)) { return $null }
  $age = Get-StateAge
  if ($null -ne $age -and $age -gt 240) { return $null }
  return [int]$st.pid
}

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
  # Keep the model in memory. Ollama unloads it after a few idle minutes by
  # default, and the next visitor then waits for a 7.5 GB reload - which is what
  # made a working machine look like it was hanging.
  $env:OLLAMA_KEEP_ALIVE = "-1"
  try { Start-Process -FilePath $exe -ArgumentList "serve" -WindowStyle Hidden } catch { Log ("cannot start runtime: " + $_.Exception.Message) }
  Start-Sleep -Seconds 8
}

# Load the model before anyone asks a question, so the first real visitor gets a
# normal answer instead of a cold start.
function WarmModel {
  try {
    $payload = @{ model = $Model; stream = $false; messages = @(@{ role = "user"; content = "ok" }); options = @{ num_predict = 1 } } | ConvertTo-Json -Depth 6 -Compress
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $null = Invoke-WebRequest -Uri "http://127.0.0.1:11500/v1/chat/completions" -Method Post -Body $payload -ContentType "application/json" -Headers @{ Authorization = ("Bearer " + $Token) } -TimeoutSec 300 -UseBasicParsing
    $sw.Stop()
    Log ("model warm in " + [int]$sw.Elapsed.TotalSeconds + "s")
  } catch { Log ("warm-up failed: " + $_.Exception.Message) }
}

function EnsureProxy {
  if (ProxyUp) { return }
  Log "starting gate"
  Start-Process -FilePath "powershell.exe" -ArgumentList ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -Key "{1}"' -f $proxyScript, $Token) -WindowStyle Hidden
  Start-Sleep -Seconds 3
}

if ($Action -match "^(stop|off)$") {
  Stop-Everything
  Save-State "stopped" ""
  Ok "Vega stopped. The site falls back to its other engine until you run novax again."
  exit 0
}

if ($Action -match "^(status|state)$") {
  $rt = $false
  try { $null = Invoke-WebRequest -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 3 -UseBasicParsing; $rt = $true } catch {}
  $tun = @(Get-Ours | Where-Object { $_.CommandLine -and $_.CommandLine -like "*cloudflared*" }).Count -gt 0
  $st = Get-State
  $alivePid = Get-AlivePid
  if ($alivePid) { Ok ("Background: running (last heartbeat " + $st.at + ")") } else { Warn "Background: not running" }
  if ($rt) { Ok "Model runtime: up" } else { Warn "Model runtime: not answering" }
  if (ProxyUp) { Ok "Local gate: up" } else { Warn "Local gate: not answering" }
  if ($tun) { Ok "Tunnel: running" } else { Warn "Tunnel: not running" }
  if ($alivePid -and $rt -and (ProxyUp) -and $tun) { Ok "Vega looks healthy. The site is using this machine." }
  elseif (-not $alivePid) { Say "Type novax to start it." }
  else { Say "Vega is up but not fully connected yet. Give it a minute, then run novax status again." }
  exit 0
}

# ---------------------------------------------------------------------------
# Start: a short window that starts the runner hidden, waits until the site is
# actually using this machine, says so, and then closes itself. The runner
# keeps going on its own after the window is gone.
# ---------------------------------------------------------------------------
if ($Action -notmatch "^(worker|run)$") {
  if ($Action -match "^(restart|again)$") {
    # an update replaces this file, so the copy in memory has to go before the
    # new one starts, or two runners would fight over the same tunnel
    Stop-Everything
    Start-Sleep -Seconds 1
  }
  if (Get-AlivePid) {
    Ok "Vega is already running in the background."
    Say "To check it:  novax status"
    Say "To stop it:   novax stop"
    exit 0
  }
  # Nothing is alive according to state.json, but a leftover process can still be
  # sitting there holding the tunnel port and blocking the new runner - that is
  # what left the old copy saying "already running" while status said otherwise.
  $stale = @(Get-Ours)
  if ($stale.Count -gt 0) {
    Log ("clearing " + $stale.Count + " stale process(es) before starting")
    Stop-Everything
    Start-Sleep -Seconds 1
  }
  Write-Host ""
  Say "Starting Vega in the background."
  Say ("Log file: " + $log)
  $self = $PSCommandPath
  if (-not $self) { $self = $MyInvocation.MyCommand.Path }
  # Start-Process (shell execute) puts the worker in its own process tree, so
  # closing this window cannot take it down. The old Process.Start with
  # UseShellExecute=$false kept it tied to this console: closing the window ended
  # the runner, which is exactly what happened to him once.
  $argLine = ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" -Action worker' -f $self)
  $launched = $false
  try {
    Start-Process -FilePath "powershell.exe" -ArgumentList $argLine -WindowStyle Hidden -ErrorAction Stop | Out-Null
    $launched = $true
  } catch {
    Log ("Start-Process failed: " + $_.Exception.Message)
  }
  if (-not $launched) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = "powershell.exe"
    $psi.Arguments = $argLine
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    try { $null = [System.Diagnostics.Process]::Start($psi) } catch {
      Warn ("Could not start Vega: " + $_.Exception.Message)
      exit 1
    }
  }
  $deadline = (Get-Date).AddSeconds(150)
  $seen = ""
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 2
    $st = Get-State
    if (-not $st) { continue }
    if ($st.phase -ne $seen) {
      $seen = $st.phase
      if ($seen -eq "runtime") { Ok "Model runtime is up." }
      elseif ($seen -eq "gate") { Ok "Local gate is up." }
      elseif ($seen -eq "tunnel") { Say "Opening the tunnel to the site..." }
      elseif ($seen -eq "error") { Warn $st.message }
    }
    if ($st.phase -eq "connected") {
      Write-Host ""
      Ok "Connected. The site is now using this machine."
      Say "Vega keeps running in the background. You can close this window."
      Say "To check it:  novax status"
      Say "To stop it:   novax stop"
      Write-Host ""
      Start-Sleep -Seconds 5
      exit 0
    }
    if ($st.phase -eq "error") {
      Say ("Log file: " + $log)
      Start-Sleep -Seconds 3
      exit 1
    }
  }
  Warn "Vega is still starting in the background. The window did not wait for it."
  Say "It is waiting for two things: the local model server on this PC, and the tunnel to the site."
  Say "If the model server is not running, start it and then type:  novax status"
  Say ("Log file: " + $log)
  Start-Sleep -Seconds 3
  exit 0
}

# ---------------------------------------------------------------------------
# Worker: the part that stays up. No window, no output the person has to watch.
# ---------------------------------------------------------------------------
$alivePid = Get-AlivePid
if ($alivePid -and $alivePid -ne $PID) { Log ("another runner is already up (pid " + $alivePid + ")"); exit 0 }
# Only the helpers, never the window that launched us: a stale proxy or tunnel
# from a dead runner is exactly what has to go.
$staleHelpers = @(Get-Ours | Where-Object { $_.CommandLine -and (
  $_.CommandLine -like "*$Root\vega-proxy.ps1*" -or $_.CommandLine -like "*$Root\cloudflared.exe*") })
if ($staleHelpers.Count -gt 0) {
  Log ("clearing " + $staleHelpers.Count + " stale helper(s)")
  foreach ($x in $staleHelpers) { try { Stop-Process -Id $x.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }
}

Add-Type -Namespace Novax -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);' | Out-Null
$ES_CONTINUOUS = [uint32]2147483648
$ES_SYSTEM_REQUIRED = [uint32]1
[void][Novax.Power]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED)

Save-State "starting" ""
Log "runner started"
EnsureRuntime
Save-State "runtime" ""
EnsureProxy
Save-State "gate" ""

try {
  while ($true) {
    EnsureRuntime
    EnsureProxy
    Log "starting tunnel"
    if (-not (Test-Path $cf)) {
      Save-State "error" "The tunnel helper is missing. Run the setup file again; nothing else needs to be redone."
      Log "tunnel helper missing"
      exit 1
    }
    Save-State "tunnel" ""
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
            $script:tunnelUrl = $lastUrl
            Log "tunnel $lastUrl"
            if (Register $lastUrl) {
              if (-not $announced) {
                Ok "Connected. The site is now using this machine."
                Save-State "connected" ""
                Log "connected"
                $announced = $true
                # Load the model now, in the background, so the first visitor
                # does not pay for the cold start.
                WarmModel
              }
            }
            $lastBeat = Get-Date
          }
          if ($null -ne $line) {
            $tail += $line
            if ($tail.Count -gt 6) { $tail = $tail[($tail.Count - 6)..($tail.Count - 1)] }
            if (-not $lastUrl -and $line.Trim()) { Log ("tunnel: " + $line.Trim()) }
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
        Save-State $script:phase ""
        if (-not $lastUrl) { Log ("still connecting " + [int]((Get-Date) - $started).TotalSeconds + "s") }
      }
      if (-not $lastUrl -and ((Get-Date) - $started).TotalSeconds -ge 75) {
        Log "tunnel did not connect; restarting"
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
      Log "tunnel stopped before it connected"
      foreach ($t in $tail) { Log ("tunnel: " + $t) }
    }
    Start-Sleep -Seconds 5
  }
} finally {
  [void][Novax.Power]::SetThreadExecutionState($ES_CONTINUOUS)
  Log "runner stopped"
  Save-State "stopped" ""
}
