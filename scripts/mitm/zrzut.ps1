param(
  [Parameter(Mandatory = $true)][string]$Name,
  [string]$OutDir = 'docs\testy\mitm\urzadzenie'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$out = Join-Path $root $OutDir
New-Item -ItemType Directory -Force -Path $out | Out-Null

$adb = Join-Path $env:LOCALAPPDATA 'Android\Sdk\platform-tools\adb.exe'
if (-not (Test-Path $adb)) {
  $cmd = Get-Command adb -ErrorAction SilentlyContinue
  if (-not $cmd) { throw 'Nie znaleziono adb (Android SDK platform-tools).' }
  $adb = $cmd.Source
}

$file = Join-Path $out "$Name.png"
cmd /c "`"$adb`" exec-out screencap -p > `"$file`""
$size = (Get-Item $file).Length
if ($size -lt 1000) { throw "Zrzut $file jest pusty ($size B). Czy telefon jest podlaczony (adb devices)?" }
Write-Host "Zapisano $file ($size B)"
