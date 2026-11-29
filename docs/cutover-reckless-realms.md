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

Fix anything `doctor` reports except missing labels and the missing project config.

## 2. Install the plugin

Install the `github-automation` plugin (in `skills/github-automation` in this repo) for the
`claude` CLI the daemon will use. `doctor` checks that it is found.

## 3. Start the daemon with automation off

```powershell
node dist/cli.js start
node dist/cli.js open
```

Automation is off per project until you turn it on, so the daemon only reads.

## 4. Project settings screen (each writes to GitHub)

1. **Create labels:** adds the missing labels in both repos (`triaging`, `ai-session`,
   `nightshift:needs-you`, `nightshift-config`, and any others `doctor` listed).
2. **Save the YAML:** opens a PR adding `.nightshift/project.yaml` to the game repo, labelled
   `nightshift-config`. Review and merge it yourself; the app never merges its own config PRs.
3. **Install the release-note workflow:** opens a PR adding
   `.github/workflows/nightshift-release-note.yml`. Merge it yourself.
4. **Set the webhook secret:** paste the Discord webhook into the write-only field. It needs repo
   admin. The app encrypts it with the repo's key and never stores it.
5. **Test post:** sends a `[test]` message through the workflow.

## 5. Stop the old supervisors

End the running `supervise-implementation` and `triage` sessions so two systems don't work the same
tickets. Let in-flight workers finish or stop them; their PRs stay open.

## 6. Adopt in-flight work

```powershell
node dist/cli.js adopt Reckless-Software/reckless-realms --list
node dist/cli.js adopt Reckless-Software/reckless-realms
```

For each open worker PR, confirm the ticket and whether it is player-facing; the app adds the run
marker and the `ai-session` label so the PR job can merge it. For each `AI READY` ticket still
assigned to you with no PR, choose whether to unassign it so the queue picks it up again.

## 7. Turn automation on

On the Project settings screen, switch automation on. Watch **Overview**, **Needs you** and
**Pull requests** for the first triage, implementation and merge.

## 8. Retire the old skills

After a week of both repos running with no gaps, remove `triage` and `supervise-implementation`
from the `reckless-realms` plugin. `test` stays.
