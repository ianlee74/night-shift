# Silent install, check, silent uninstall of the built installer (dist/latest.yml names it).
# Set SIGN_PUBLISHER to also check that the app and uninstaller are signed by that publisher.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'dist'
$publisher = $env:SIGN_PUBLISHER

function Fail($m) { Write-Host "Smoke install FAILED: $m"; exit 1 }
function WaitFor($what, [scriptblock]$test, $seconds = 120) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) { if (& $test) { return } Start-Sleep -Seconds 2 }
  Fail "timed out waiting for $what"
}
# The install folder, from the uninstall entry. electron-builder writes no InstallLocation there, so
# it comes from UninstallString: "C:\...\Uninstall Night Shift.exe" /currentuser.
function InstallDirFrom($uninstallString) {
  if ($uninstallString -match '^\s*"([^"]+)"') { return Split-Path -Parent $Matches[1] }
  return $null
}
function FindInstall {
  foreach ($k in Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue) {
    $p = Get-ItemProperty $k.PSPath
    if ($p.DisplayName -eq 'Night Shift' -and $p.UninstallString) { return InstallDirFrom $p.UninstallString }
  }
  return $null
}
function UserPath { (Get-ItemProperty 'HKCU:\Environment' -ErrorAction SilentlyContinue).Path }
function OnPath($bin) { [bool]((UserPath) -split ';' | Where-Object { $_.TrimEnd('\') -ieq $bin.TrimEnd('\') }) }
function CheckSigned($file) {
  $s = Get-AuthenticodeSignature -LiteralPath $file
  if ($s.Status -ne 'Valid') { Fail "$file is $($s.Status), not Valid" }
  $cn = ($s.SignerCertificate.Subject -split ',\s*' | Where-Object { $_ -like 'CN=*' } | Select-Object -First 1) -replace '^CN=', '' -replace '^"|"$', ''
  if ($cn -ne $publisher) { Fail "$file is signed by '$cn', expected '$publisher'" }
}

$line = Get-Content (Join-Path $dist 'latest.yml') | Where-Object { $_ -match '^path:' } | Select-Object -First 1
if (-not $line) { Fail 'no path: line in dist/latest.yml' }
$installer = Join-Path $dist (($line -replace '^path:\s*', '').Trim().Trim('"', "'"))
if (-not (Test-Path $installer)) { Fail "$installer not found" }

if (FindInstall) { Fail 'Night Shift is already installed on this machine; run this on a clean runner.' }

Write-Host "Installing $installer"
# winget relies on the exit code, so it must be 0.
$proc = Start-Process -FilePath $installer -ArgumentList '/S' -PassThru -Wait
if ($proc.ExitCode -ne 0) { Fail "silent install exited with $($proc.ExitCode)" }
$dir = $null
WaitFor 'the install to finish' { $script:dir = FindInstall; $script:dir -and (Test-Path (Join-Path $script:dir 'Night Shift.exe')) }
Write-Host "Installed to $dir"

foreach ($rel in 'Night Shift.exe', 'resources\bin\ns.cmd', 'resources\app-update.yml') {
  WaitFor $rel { Test-Path (Join-Path $dir $rel) } 30
}

# winget and the in-app updater both read this entry: its version must match this build.
$wanted = ((Get-Content (Join-Path $dist 'latest.yml') | Where-Object { $_ -match '^version:' } | Select-Object -First 1) -replace '^version:\s*', '').Trim().Trim('"', "'")
$entry = Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' | Where-Object { (Get-ItemProperty $_.PSPath).DisplayName -eq 'Night Shift' } | Select-Object -First 1
if (-not $entry) { Fail 'no uninstall entry for Night Shift' }
$shown = (Get-ItemProperty $entry.PSPath).DisplayVersion
if ($shown -ne $wanted) { Fail "uninstall entry DisplayVersion is '$shown', latest.yml says '$wanted'" }
Write-Host "ProductCode: $($entry.PSChildName)"
if (Get-Process -Name 'Night Shift' -ErrorAction SilentlyContinue) { Fail 'the silent install started Night Shift' }

$bin = Join-Path $dir 'resources\bin'
if (-not (OnPath $bin)) { Fail "user PATH doesn't contain $bin" }

if ($publisher) {
  CheckSigned (Join-Path $dir 'Night Shift.exe')
  CheckSigned (Join-Path $dir 'Uninstall Night Shift.exe')
} else {
  Write-Host 'SIGN_PUBLISHER not set: skipping signature checks (unsigned build).'
}

Get-Process -Name 'Night Shift' -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2

Write-Host 'Uninstalling'
# The uninstaller can return before it finishes, so poll for the result.
$un = Start-Process -FilePath (Join-Path $dir 'Uninstall Night Shift.exe') -ArgumentList '/S' -PassThru -Wait
if ($un.ExitCode -ne 0) { Fail "silent uninstall exited with $($un.ExitCode)" }
WaitFor 'the uninstall to finish' { -not (FindInstall) -and -not (Test-Path (Join-Path $dir 'Night Shift.exe')) } 90
if (OnPath $bin) { Fail 'PATH entry still present after uninstall' }

Write-Host 'Smoke install passed.'
