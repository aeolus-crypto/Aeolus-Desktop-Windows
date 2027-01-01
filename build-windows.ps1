$ErrorActionPreference = 'Stop'
$App = Join-Path $PSScriptRoot 'app'
$Bin = Join-Path $App 'resources\bin-win'
$Setup = Join-Path $App 'dist\Aeolus-Wallet-v1.4.2-Setup-x64.exe'

function Run($exe) { & $exe @args; if ($LASTEXITCODE -ne 0) { throw "$exe $($args -join ' ') failed (exit code $LASTEXITCODE)" } }
function Test-Engine { (Test-Path (Join-Path $Bin 'aeolus-engine.exe')) -and (Test-Path (Join-Path $Bin 'tor.exe')) }

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js is not installed. Get the LTS version from https://nodejs.org, then open a new PowerShell window.' }
$node = [version]((& node -v).TrimStart('v'))
if ($node -lt [version]'22.12.0') { throw "Node.js $node is too old. Install 22.12 or newer." }

if (-not (Test-Engine)) {
  if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) { throw 'WSL is not installed. Run "wsl --install" as administrator, restart, then install Docker Desktop.' }
  Write-Host 'Compiling the wallet engine and Tor. The first build takes a while.'
  Run wsl.exe --cd $PSScriptRoot --exec bash windows/build_windows.sh
  if (-not (Test-Engine)) { throw "The engine build finished but $Bin is incomplete." }
}

Push-Location $App
try {
  Run npm.cmd ci --no-audit --no-fund
  Run npm.cmd run dist:win
} finally { Pop-Location }

if (-not (Test-Path $Setup)) { throw "The build finished but $Setup was not created." }
Write-Host "DONE: $Setup" -ForegroundColor Green
Write-Host "SHA256: $((Get-FileHash -Algorithm SHA256 $Setup).Hash.ToLower())"
