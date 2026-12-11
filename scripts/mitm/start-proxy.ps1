param(
  [int]$Port = 8080,
  [string]$OutDir = 'docs\testy\mitm\urzadzenie'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$out = Join-Path $root $OutDir
New-Item -ItemType Directory -Force -Path $out | Out-Null

$mitm = Join-Path $env:USERPROFILE '.securebank-mitm\Scripts\mitmdump.exe'
if (-not (Test-Path $mitm)) {
  throw "Brak mitmdump w $mitm. Zainstaluj: python -m venv $env:USERPROFILE\.securebank-mitm; $env:USERPROFILE\.securebank-mitm\Scripts\python -m pip install mitmproxy pillow"
}

$ips = Get-NetIPAddress -AddressFamily IPv4 |
  Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -in @('Dhcp', 'Manual') } |
  Select-Object -ExpandProperty IPAddress

Write-Host ''
Write-Host 'Ustaw na telefonie (Wi-Fi -> ta siec -> Proxy: Reczne):' -ForegroundColor Yellow
foreach ($ip in $ips) { Write-Host "  Host: $ip   Port: $Port" -ForegroundColor Yellow }
Write-Host 'Certyfikat proxy na telefonie: w Chrome otworz http://mitm.it' -ForegroundColor Yellow
Write-Host 'Zatrzymanie: Ctrl+C (zapisze podsumowanie do logu)' -ForegroundColor Yellow
Write-Host ''

$env:SECUREBANK_MITM_LOG = Join-Path $out 'mitm-audit.jsonl'
$script = Join-Path $root 'scripts\mitm\securebank_audit.py'
& $mitm --listen-host 0.0.0.0 -p $Port -s $script --set termlog_verbosity=warn |
  Tee-Object -FilePath (Join-Path $out 'mitmdump-console.txt') -Append
