# Sets up the notes demo in a throwaway Night Shift home. Run from the repo root:
#   1. .\docs\examples\notes-demo\try-it.ps1 prepare     (makes the home, copies the module, sample notes)
#   2. start the app with that home (the script prints the command)
#   3. .\docs\examples\notes-demo\try-it.ps1 configure   (trusts the module, adds provider/connector/workers/pipeline)
# Everything lives under $env:TEMP\ns-demo; prepare clears it each time.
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
  Set-Content (Join-Path $notes "inbox\tiny.txt") "ok"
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
put connector @{ id = "notes"; name = "Notes"; type = "demo-notes"; config = @{ dir = $notes } }
put worker @{ id = "notes-triage"; name = "Notes triage"; role = "triage"; module = "demo-notes-triage"; automation = $true; grants = @(@{ connector = "notes"; access = "read" }) }
put worker @{ id = "summarizer"; name = "Summarizer"; role = "builder"; module = "demo-notes-summarizer"; automation = $true; grants = @(@{ connector = "notes"; access = "write" }); accepts = @(@{ type = "summary" }) }
put pipeline @{ id = "notes"; name = "Notes to summaries"; automation = $true; intake = @(@{ connector = "notes"; intervalSec = 15 }); triage = "notes-triage"; routes = @(@{ type = "summary" }) }
Write-Host "Configured. Watch it with:  `$env:NIGHT_SHIFT_HOME = '$homeDir'; npm run ns -- work list"
Write-Host "Summaries land in $notes\summaries"
