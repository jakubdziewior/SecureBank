param(
  [int]$Port = 8082,
  [string]$OutDir = 'docs\testy\mitm\z7-release\lab'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$out = Join-Path $root $OutDir
New-Item -ItemType Directory -Force -Path $out | Out-Null

$venv = Join-Path $env:USERPROFILE '.securebank-mitm\Scripts'
$mitm = Join-Path $venv 'mitmdump.exe'
$python = Join-Path $venv 'python.exe'
if (-not (Test-Path $mitm)) { throw "Brak mitmdump w $mitm (patrz docs\testy\mitm\README.md)." }

$supabaseUrl = (Get-Content (Join-Path $root '.env') | Where-Object { $_ -match '^\s*EXPO_PUBLIC_SUPABASE_URL\s*=' }) -replace '^[^=]*=\s*', '' -replace '["'']', ''
$supabaseHost = ([Uri]$supabaseUrl.Trim()).Host
if (-not (Resolve-DnsName $supabaseHost -ErrorAction SilentlyContinue)) {
  throw "Host $supabaseHost nie rozwiazuje sie w DNS. Projekt Supabase jest wstrzymany (Paused) albo usuniety - przywroc go w panelu."
}

$audit = Join-Path $out 'mitm-audit.jsonl'
$console = Join-Path $out 'mitmdump-console.txt'
$clientOut = Join-Path $out 'lab-client-output.txt'
Set-Content -Path $audit -Value '' -Encoding utf8 -NoNewline

$env:SECUREBANK_MITM_LOG = $audit
$env:PYTHONUNBUFFERED = '1'
$proc = Start-Process -FilePath $mitm -PassThru -NoNewWindow `
  -ArgumentList @('--listen-host', '127.0.0.1', '-p', $Port, '-s', (Join-Path $root 'scripts\mitm\securebank_audit.py'), '--set', 'termlog_verbosity=warn') `
  -RedirectStandardOutput $console -RedirectStandardError (Join-Path $out 'mitmdump-stderr.txt')

try {
  $ready = $false
  for ($i = 0; $i -lt 60; $i++) {
    if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { $ready = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) { throw "mitmdump nie nasluchuje na porcie $Port." }

  $client = Join-Path $root 'scripts\mitm\lab-client.mjs'
  $lines = @("Data: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  proxy: mitmdump 127.0.0.1:$Port", '')
  $lines += & node $client direct-pins
  $lines += ''
  foreach ($mode in 'no-pinning', 'pinned', 'ios-pinned', 'system-only') {
    $lines += & node $client $mode "127.0.0.1:$Port"
    $lines += ''
  }
  $lines | Set-Content -Path $clientOut -Encoding utf8
  Start-Sleep -Seconds 2
}
finally {
  Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
}

$render = Join-Path $root 'scripts\mitm\render_log.py'
& $python $render $clientOut (Join-Path $out 'zrzut-01-klient-tryby.png') 'Z7 K2 - klient laboratoryjny: piny z konfiguracji release przez mitmproxy'
& $python $render $console (Join-Path $out 'zrzut-02-mitmdump-konsola.png') 'Z7 K2 - konsola mitmdump'
& $python $render $audit (Join-Path $out 'zrzut-03-mitm-audit-jsonl.png') 'Z7 K2 - log audytu proxy (tylko nazwy sekretow, bez wartosci)'

$leaks = Select-String -Path $audit, $console, $clientOut -Pattern 'eyJ[A-Za-z0-9_-]{8,}\.' -List
if ($leaks) { Write-Warning "W logach jest wartosc JWT: $($leaks.Path -join ', ')" } else { Write-Host 'Kontrola: brak wartosci JWT w zapisanych logach.' }
Get-Content $clientOut
