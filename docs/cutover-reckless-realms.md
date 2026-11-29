# Reckless Realms cut-over runbook

Steps to move Reckless Realms from the `reckless-realms:triage` and
`reckless-realms:supervise-implementation` skills to Night Shift. Every step that writes to
GitHub is the owner's to run, in this order. Nothing here has been done yet.

## 1. Install and check

```powershell
cd apps/night-shift
npm install
npm run build
node dist/cli.js add-project --repo Reckless-Software/reckless-realms --checkout <game checkout> --config examples/reckless-realms.project.yaml
node dist/cli.js doctor
```

Fix anything `doctor` reports except the missing project config.

## 2. Plugins

Nothing to install for Night Shift itself: runs load `github-automation` and `sdlc` from this
repo's `skills/` folder, and turn off your installed `sdlc` for the run so the skills don't load
twice. `reckless-realms` must stay installed for `claude` (for its `test` skill). `doctor` checks
all three.

## 3. Start the daemon with automation off

```powershell
node dist/cli.js start
node dist/cli.js open
```

Automation is off per project until you turn it on, so the daemon only reads.

## 4. Project settings screen (each writes to GitHub)

1. **Labels:** nothing to create. Night Shift uses only `needs-triage`, `AI READY`, `question` and
   `NEEDS MANUAL REVIEW`, which both repos already have (checked 2026-11-29). The old `triaging`
   label is no longer used; delete it once the old skills are retired if you like.
2. **Save the YAML:** opens a PR adding `.nightshift/project.yaml` to the game repo. Review and
   merge it yourself; the app never merges its own config PRs.
3. **Install the release-note workflow:** opens a PR adding
   `.github/workflows/nightshift-release-note.yml`. Merge it yourself.
4. **Set the webhook secret:** paste the Discord webhook into the write-only field. It needs repo
   admin. The app encrypts it with the repo's key and never stores it.
5. **Test post:** sends a `[test]` message through the workflow.

## 5. Stop the old supervisors

End the running `supervise-implementation` and `triage` supervisor sessions so two systems don't
work the same tickets. Leave their workers running for now: step 6 hands them off or lets them
finish. Their PRs stay open.

## 6. Hand off or adopt in-flight work

For a worker session you want Night Shift to finish, tell it to hand off
(`supervise-implementation` §8): it pushes its branch, posts the `nightshift:handoff` marker from
your account, unassigns the ticket and archives. The next implementation run continues that branch.

For anything else (workers you stopped, or work with no live session):

```powershell
node dist/cli.js adopt Reckless-Software/reckless-realms --list
node dist/cli.js adopt Reckless-Software/reckless-realms
```

For each open worker PR, confirm the ticket and whether it is player-facing; the app adds the run
marker so the PR job can merge it. For each `AI READY` ticket still
assigned to you with no PR, choose whether to unassign it so the queue picks it up again.

## 7. Turn automation on

On the Project settings screen, switch automation on. Watch **Overview**, **Needs you** and
**Pull requests** for the first triage, implementation and merge.

## 8. Retire the old skills

After a week of both repos running with no gaps, remove `triage` and `supervise-implementation`
from the `reckless-realms` plugin. `test` stays.
