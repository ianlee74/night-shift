# Sets up the notes demo in a throwaway Night Shift home. Run from the repo root:
#   1. .\docs\examples\notes-demo\try-it.ps1 prepare     (makes the home, copies the module, sample notes)
#   2. start the app with that home (the script prints the command)
#   3. .\docs\examples\notes-demo\try-it.ps1 configure   (trusts the module, adds provider, project and pipeline)
# Everything lives under $env:TEMP\ns-demo; prepare clears it each time.
# If PowerShell won't run this script: Set-ExecutionPolicy -Scope Process Bypass
param([Parameter(Mandatory)][ValidateSet("prepare", "configure")] [string]$Step, [string]$Model = "haiku")
$ErrorActionPreference = "Stop"
$demo = Join-Path $env:TEMP "ns-demo"
$homeDir = Join-Path $demo "home"
$notes = Join-Path $demo "notes"
$env:NIGHT_SHIFT_HOME = $homeDir
# node --import tsx, not npx: npm's npx.ps1 shim drops arguments passed with @args.
function ns { node --import tsx src/cli/index.ts @args; if ($LASTEXITCODE) { throw "ns $args failed ($LASTEXITCODE)" } }

if ($Step -eq "prepare") {
  # Always start clean, so earlier runs don't show up in work list.
  if (Test-Path $demo) {
    try { Remove-Item -Recurse -Force $demo } catch { throw "Couldn't clear $demo. Close the demo app first, then run prepare again." }
  }
  $mod = Join-Path $homeDir "modules\notes-demo"
  New-Item -ItemType Directory -Force $mod, (Join-Path $notes "inbox") | Out-Null
  Copy-Item (Join-Path $PSScriptRoot "index.mjs") $mod
  Set-Content (Join-Path $notes "inbox\standup.txt") @"
Standup, Tuesday. Priya finished the login retry fix and it's waiting on review. Marco is blocked on
the staging database migration because the backup job failed overnight; ops is looking at it. We agreed
to move the release from Thursday to Friday so QA has a full day. Next standup is Wednesday at 9.
"@
  Write-Host "Prepared $demo. Now start the app in another terminal:"
  Write-Host "  `$env:NIGHT_SHIFT_HOME = '$homeDir'; npm run app"
  exit 0
}

$cfg = Join-Path $demo "cfg"
New-Item -ItemType Directory -Force $cfg | Out-Null
function put($kind, $obj) {
  $f = Join-Path $cfg "$kind-$($obj.id).json"
  $obj | ConvertTo-Json -Depth 10 | Set-Content $f
  ns $kind put $f
}
ns module trust notes-demo
put provider @{ id = "cc"; name = "Claude Code"; type = "claude-code"; config = @{ model = $Model; askModel = $Model }; isDefault = $true }
put project @{ id = "demo"; name = "Notes demo" }
# The pipeline file names the notes folder as NOTES_DIR; fill it in (single quotes keep YAML paths literal).
$yaml = (Get-Content (Join-Path $PSScriptRoot "pipeline.yaml") -Raw).Replace('"NOTES_DIR"', "'" + $notes.Replace("'", "''") + "'")
$file = Join-Path $cfg "pipeline.yaml"
Set-Content $file $yaml
ns pipeline import $file --project demo
ns pipeline start notes
Write-Host "Configured. In a terminal with NIGHT_SHIFT_HOME set to '$homeDir', watch it with:"
Write-Host "  npm run ns -- work list"
Write-Host "  npm run ns -- ask list"
Write-Host "  npm run ns -- answer <id> --choice save"
Write-Host "The summary lands in $notes\summaries"
