<#
  Signs the Windows release files on your own PC.
    powershell -ExecutionPolicy Bypass -File .\sign-aeolus-windows.ps1
  Put it in a new folder with only Aeolus-Wallet-v1.1.1-Setup-x64.exe, Aeolus-Wallet-v1.1.1-win-x64.zip or both.
  Needs Gpg4win. With a code-signing certificate, add
  -PfxFile C:\path\cert.pfx or -CertThumbprint <thumbprint>, and install signtool from the Windows SDK.
  The first run makes your GPG key. It stays in %APPDATA%\gnupg: back it up offline and never upload it.
#>
param(
  [string]$PfxFile = '',
  [string]$CertThumbprint = ''
)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$Name = 'Aeolus Wallet Release <aeoluswallet@protonmail.com>'

function Find-Tool($names, $extra) {
  foreach ($n in $names) { $c = Get-Command $n -ErrorAction SilentlyContinue; if ($c) { return $c.Source } }
  foreach ($p in $extra) { if (Test-Path $p) { return $p } }
  return $null
}
$gpg = Find-Tool @('gpg') @("${env:ProgramFiles(x86)}\GnuPG\bin\gpg.exe", "$env:ProgramFiles\GnuPG\bin\gpg.exe")
if (-not $gpg) { throw 'gpg not found. Install Gpg4win from https://gpg4win.org and run this again.' }
function Run($exe) { & $exe @args; if ($LASTEXITCODE -ne 0) { throw "$exe failed ($LASTEXITCODE)" } }
# Windows PowerShell 5.1 stops on redirected stderr when the preference is Stop.
function Test-Gpg { $ErrorActionPreference = 'Continue'; & $gpg @args *> $null; $LASTEXITCODE -eq 0 }

$zip = Get-ChildItem -Filter 'Aeolus-Wallet-v1.1.1-win-x64.zip' | Select-Object -First 1
$setup = Get-ChildItem -Filter 'Aeolus-Wallet-v1.1.1-Setup-x64.exe' | Select-Object -First 1
if (-not $zip -and -not $setup) { throw 'Aeolus-Wallet-v1.1.1-Setup-x64.exe or Aeolus-Wallet-v1.1.1-win-x64.zip is not in this folder' }

if ($PfxFile -or $CertThumbprint) {
  $signtool = Find-Tool @('signtool') (Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | ForEach-Object FullName)
  if (-not $signtool) { throw 'signtool not found. Install the Windows SDK (signing tools) and run this again.' }
  $targets = @()
  if ($zip) {
    $work = Join-Path $env:TEMP ('aeolus-sign-' + [guid]::NewGuid())
    Expand-Archive $zip.FullName $work
    $targets += @('Aeolus Wallet.exe', 'resources\bin\aeolus-engine.exe', 'resources\bin\tor.exe') | ForEach-Object { Join-Path $work $_ }
  }
  if ($setup) { $targets += $setup.FullName }
  $how = if ($PfxFile) { @('/f', $PfxFile) } else { @('/sha1', $CertThumbprint) }
  foreach ($t in $targets) {
    Run $signtool sign @how /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 /d 'Aeolus Wallet v1.1.1' $t
    Run $signtool verify /pa /q $t
  }
  if ($zip) {
    Remove-Item $zip.FullName
    Compress-Archive -Path (Join-Path $work '*') -DestinationPath $zip.FullName
    Remove-Item -Recurse -Force $work
  }
  Write-Host "Code-signed: $(($targets | Split-Path -Leaf) -join ', ')"
} else {
  Write-Host 'No certificate given: the programs stay without a Windows publisher signature (SmartScreen will warn).'
}

if (-not (Test-Gpg --list-secret-keys $Name)) {
  Write-Host 'Creating your GPG release key. Pick a strong passphrase.'
  Run $gpg --quick-generate-key $Name ed25519 sign 3y
}
$Fpr = (& $gpg --list-keys --with-colons $Name | Select-String '^fpr' | Select-Object -First 1).ToString().Split(':')[9]
Run $gpg --armor --yes --output aeolus-release.asc --export $Fpr
Set-Content -NoNewline -Encoding ascii aeolus-release.fpr $Fpr
$files = Get-ChildItem -File | Where-Object { $_.Name -match '\.(zip|exe|AppImage|deb)$' } | Sort-Object Name
$lines = $files | ForEach-Object { (Get-FileHash -Algorithm SHA256 $_.FullName).Hash.ToLower() + '  ' + $_.Name }
[IO.File]::WriteAllText((Join-Path $PWD 'SHA256SUMS'), (($lines -join "`n") + "`n"))
Run $gpg --batch --yes --armor --detach-sign --local-user "$Fpr!" --digest-algo SHA512 -o SHA256SUMS.asc SHA256SUMS

if (-not (Test-Gpg --verify SHA256SUMS.asc SHA256SUMS)) { throw 'GPG check FAILED' }
foreach ($l in Get-Content SHA256SUMS) {
  $h, $n = $l -split '  ', 2
  if ((Get-FileHash -Algorithm SHA256 $n).Hash.ToLower() -ne $h) { throw "checksum FAILED for $n" }
}

Write-Host ''
Write-Host "Done. Upload to the GitHub release: $($files.Name -join ', '), SHA256SUMS, SHA256SUMS.asc, aeolus-release.asc"
Write-Host "BACK UP $env:APPDATA\gnupg to an offline USB stick. Never upload it."
