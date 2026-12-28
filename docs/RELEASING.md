# Releasing Night Shift

For the maintainer. Releases are automatic: every merge to `main` starts a release, which waits for
30 quiet minutes so a burst of merges goes out together. Nobody bumps the version or pushes a tag.
The workflows build the installer, sign it if signing is set up, verify it, and only then publish the
GitHub Release. Installed apps update from it.

## Signed or unsigned

Releases are **unsigned** until signing is set up. A release signs once any `SIGN_*` repository
variable exists (and then fails unless all of them do); with none, it builds unsigned, shows a
warning in the run and adds a SmartScreen note to the release notes. Users then see "Windows
protected your PC" and press **More info → Run anyway**. Updates still work: an unsigned install
has no `publisherName`, so it accepts the next update whether it is signed or not.

To start signing later, do the signing parts of [One-time setup](#one-time-setup) and run
`dry-run` once; the next release is signed. From then on, keep the same CN (see
[Keep the publisher the same](#keep-the-publisher-the-same)). When you do, put the signing
sentences back in the README, user guide, QUICKSTART, SECURITY.md and website note.

## How a release happens

1. A pull request is merged to `main`. **Release now** (`.github/workflows/release-now.yml`) starts.
2. It works out the next version (`npm run release:plan`, `scripts/release-plan.ts`): it lists the
   commits on `main` since the latest GitHub Release, finds the pull request each came from, and
   takes the biggest bump among them (see [Version numbers](#version-numbers)). If that is none,
   the run ends and nothing is released.
3. It waits 30 minutes. Another merge in that time cancels the run, and the new run starts the wait
   again, so the release waits for 30 quiet minutes. Running **Release now** by hand (Actions →
   Release now → Run workflow) skips the wait.
4. It works the version out again (labels may have changed during the wait), then builds the
   candidate: `.github/workflows/build.yml` with target `candidate`, built as that version.
5. When Release now succeeds, **Publish** (`.github/workflows/publish.yml`) checks that `main` is
   still the commit the candidate was built from (if not, a newer Release now run will release it),
   checks the installer files, commits the version to `main` as `chore(release): vX.Y.Z [skip ci]`,
   and creates the `vX.Y.Z` release on that commit with the installer, its blockmap and
   `latest.yml`. The notes are GitHub's generated notes (the merged pull requests) under a line
   saying whether the installer is signed.
6. Publish then starts Actions → Pages, so the website's Download button shows the new version, and
   submits the release to winget. If winget fails, check winget-pkgs for an open PR for that version
   (a re-run can open a duplicate), then re-run just that job.

Installed apps pick a release up within about an hour (or at once with Settings → About → **Update now**).

**If something fails.** A failed Release now publishes nothing: fix it on `main`, and the merge
starts a new release. If Publish failed before committing the version, re-run it (only while `main`
hasn't moved). If it committed the version but failed to create the release, re-running Publish does
nothing, because `main` is now the version commit: run Release now by hand (Actions → Release now →
Run workflow). It plans the same version from the latest release, builds it, and Publish finds the
version already committed and creates the release. If a published release is broken, don't delete it and reuse the number:
merge the fix, and the next release replaces it. Never re-tag a version once installs may have taken
it.

Optional, before a merge you expect to release: run the one test that talks to the real Claude Code
(`$env:CLAUDE_LIVE = "1"; npx vitest run test/claude-live.test.ts`) and `npm run e2e`. Re-record the
[website demo](WEBSITE-DEMO.md) when the app's look has changed.

Dev builds (`2.0.0-dev.*`) don't update to a release by themselves: install it by hand once.

## Version numbers

`package.json` on `main` holds the latest released version; only Publish changes it. PRs shouldn't
change `version`.

Each pull request merged since the last release counts as one change (a commit pushed without a
pull request counts on its own). The release takes the biggest bump of all its changes:

| The change | Bump |
| --- | --- |
| Label `release:none`, `release:patch`, `release:minor` or `release:major` | That one (two of them on one PR fail the run) |
| Title starting `feat:` (or `feat(scope):`) | minor |
| Title with `!` before the colon (`feat!:`), or `BREAKING CHANGE:` in the description | major |
| Title starting `docs:`, `chore:`, `test:`, `ci:` or `build:` | none |
| Anything else, including plain titles | patch |

So with no labels and plain titles every merge is a patch release. Put `release:minor` on a pull
request that adds a feature, and `release:none` on one that changes nothing a user gets (docs, CI,
tests), to keep it out of a release on its own. Labels can be changed until the 30-minute wait ends.

## The workflows

| Workflow | Runs | Does |
| --- | --- | --- |
| Release now (`release-now.yml`) | Every push to `main`; Run workflow | Plan, wait, plan again, build the candidate. Cancelled by a newer push. Read-only token (plus `id-token` for signing). |
| Build installer (`build.yml`) | Called by Release now and Release | The only build. Never uploads a release. |
| Publish (`publish.yml`) | When Release now finishes on `main` | Commits the version, creates the release, starts Pages, submits to winget. Never cancelled. |
| Release (`release.yml`) | Run workflow only | Manual `dry-run`, `unsigned` and `test-feed` builds. |

Build installer, on `windows-latest`, in two jobs. **prepare** runs what packages bring (their install
scripts) and the tests, and can't sign. **build** is in the `release` environment and is the only job
that can ask for the signing identity (`id-token: write`), so it installs with `--ignore-scripts`.

In prepare:

1. `npm ci`; for a candidate or test-feed build, `npm run release:check -- X.Y.Z` (plain version)
   and `npm version X.Y.Z --no-git-tag-version`, so the app, the installer name and `latest.yml`
   carry it.
2. **Check signing is set up** (signed runs only): fails with a plain message if a repository
   variable is missing.
3. Typecheck, tests, `electron-vite build`. The built app goes to the next job as the artifact
   `night-shift-app-<version>`, kept for a day.

In build:

4. `npm ci --ignore-scripts`, the version again, the built app, `npm run installer:programs`. On a
   signed run, `azure/login` (OIDC), then `electron-builder --win --publish never` with the
   signing overrides and `forceCodeSigning=true`, so a build that can't sign fails. On an unsigned
   run, the same build without them.
5. `npm run installer:check`: no vendor SDK or program, and `resources/app-update.yml` has the feed
   and the `publisherName`.
6. `npm run release:signatures` (signed runs only): every `.exe` in `dist/win-unpacked` and the
   installer is Valid, signed by `SIGN_PUBLISHER` and timestamped.
7. `npm run release:smoke`: silent install, files, PATH, signatures, silent uninstall.
8. The installer, its blockmap and `latest.yml` become the run's artifact
   `night-shift-installer-<version>` for 14 days.

Publish, on `ubuntu-latest`:

1. `npm run release:candidate` (`scripts/release-candidate.ts`): the version the finished Release now
   run built, or nothing if it built none or `main` has moved on.
2. Downloads that artifact and checks it with `npm run release:candidate -- assets`: `latest.yml`
   is for that version and names an installer and blockmap that are there.
3. Commits `package.json` and `package-lock.json` at that version to `main`, then
   `gh release create vX.Y.Z --target <that commit> --generate-notes` with the three files, then
   checks the release has all three and isn't a draft or prerelease.
4. Two later jobs run only after that. `website` starts Actions → Pages. `winget` submits the release
   to winget: only when the repository variable `WINGET_PACKAGE_ID` is set, on `windows-latest`
   with no checkout and no npm. It downloads a pinned `wingetcreate.exe`, checks its SHA-256, and
   runs `wingetcreate update` to open a PR in `microsoft/winget-pkgs` for the installer name the
   publish job reported. It is separate, so a winget failure never changes the published release.

**Run workflow** (Actions → Release → Run workflow) has a `target`:

| Target | Does |
| --- | --- |
| `dry-run` (default) | Signed build and all checks. No upload. The installer is an artifact for 14 days. |
| `unsigned` | No signing, no signature checks, no upload. Exercises the build, `installer:check` and the smoke install. Works before the signing account exists. |
| `test-feed` | Signed once signing is set up (otherwise unsigned), built as the plain `version` input (like `1.99.0`), and uploaded to `ianlee74/night-shift-test-feed`. |

Locally, `npm run dist` builds unsigned into `dist/` and never publishes; `npm run dist:dir` is the
faster unpacked build.

## One-time setup

For an unsigned release you need steps 3 and 7 (the `release` environment, and letting Publish push
to `main`). Steps 1, 2 and 4 are for signing; step 5 for the test feed; step 6 for winget.

The signing service is **Azure Trusted Signing** (now called Artifact Signing), which electron-builder
supports natively. Check Microsoft's current pages for eligibility, pricing, the exact role name and
how certificates renew; this file doesn't repeat them.

1. **Account and identity.** Create a Trusted Signing account in Azure and complete identity
   validation (it can take days). Create a certificate profile. Note the account endpoint, account
   name, profile name and the certificate subject's **CN exactly as issued**.
2. **App registration.** In Microsoft Entra ID create an app registration with a federated
   credential for GitHub Actions: organization `ianlee74`, repository `night-shift`, entity type
   Environment, name `release` (subject `repo:ianlee74/night-shift:environment:release`). Assign it
   Microsoft's certificate-profile signer role on the Trusted Signing account.
3. **GitHub environment.** Settings → Environments → `release`. Deployment branches and tags: `main`
   only (every build runs from `main`).
4. **Repository variables** (Settings → Secrets and variables → Actions → Variables; none are
   secrets): `SIGN_ENDPOINT`, `SIGN_ACCOUNT`, `SIGN_PROFILE`, `SIGN_PUBLISHER` (the CN),
   `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`.
5. **Test feed.** Create the public repo `ianlee74/night-shift-test-feed` with one commit (a README),
   and a fine-grained personal access token with **Contents: write** on that repo only. Save it as
   the `release` environment secret `TEST_FEED_TOKEN`.
6. **winget.** The package is `ianlee74.NightShift` (moniker `night-shift`). The identifier is
   permanent once merged, so confirm it before the first submission.
   1. Create a classic personal access token with the `public_repo` scope and save it as the
      `release` environment secret `WINGET_TOKEN`. `wingetcreate` forks `microsoft/winget-pkgs` into
      your account and opens the PR from the fork. Rotate it when it expires.
   2. Pin the tool: in `release.yml` set the `wingetcreate.exe` URL to a release of
      `microsoft/winget-create` and `$expected` to the SHA-256 of that file
      (`Get-FileHash -Algorithm SHA256 wingetcreate.exe`). The job fails until the hash is right.
   3. With a release public, submit the first version by hand:
      `wingetcreate new <installer URL> --token <PAT>`. Use PackageName `Night Shift`, Publisher =
      `SIGN_PUBLISHER`, License `MIT`, PackageUrl and PublisherUrl
      `https://github.com/ianlee74/night-shift`, the description from the website, `Commands: [ns]`,
      installer type `nullsoft`, `Scope: user`, `Architecture: x64`,
      `InstallModes: [silent, silentWithProgress]`, `UpgradeBehavior: install`, no custom switches
      and no dependencies. Add `AppsAndFeaturesEntries` with `DisplayName: Night Shift` and the
      `ProductCode` that `npm run release:smoke` prints (`ProductCode: <guid>`).
   4. `winget validate <dir>`. Then on a clean VM: `winget settings --enable LocalManifestFiles` and
      `winget install --manifest <dir>`. Check no wizard pages, exit code 0, the app isn't started,
      and `ns status` works in a new terminal.
   5. Submit, and wait for the moderators. Once merged, set the repository variable
      `WINGET_PACKAGE_ID=ianlee74.NightShift` to turn on automatic submissions. Then add the
      `winget install` command to the README, user guide, QUICKSTART and website
      (`site/content/home.ts` `download.winget`, and the matching line in `test/site.test.ts`).

7. **Publish pushes to `main`.** Publish commits the release version straight to `main` (as
   `github-actions[bot]`). The ruleset protecting `main` must let it, or Publish fails with "main's
   ruleset refused the release commit" and nothing is released. Either:
   - leave out rules that require pull requests or status checks, as Markus does (Publish then
     pushes with `GITHUB_TOKEN`); or
   - keep them, and give Publish a deploy key that may bypass them: `ssh-keygen -t ed25519 -N ""
     -f release-key`, add `release-key.pub` under Settings → Deploy keys with **Allow write access**,
     save `release-key` as the repository secret `RELEASE_DEPLOY_KEY`, and add **Deploy keys** to the
     ruleset's bypass list. Publish's checkout uses the key when the secret is set.

   Then run Release now by hand. The four `release:*` labels must exist for the bump labels to be
   used.

If the first signed dry run shows the OIDC login can't sign (the TrustedSigning module needs an
environment credential), add the app's client secret as the `release` environment secret
`AZURE_CLIENT_SECRET` and pass it, with `AZURE_CLIENT_ID` and `AZURE_TENANT_ID`, as `env` on the
**Build and sign** step only.

## First release checklist

All runs are from `main` (the environment allows nothing else), so fixes land as follow-up PRs.
Use it before the first signed release, or after a big installer change.
For an unsigned first release, skip step 2 and the signing checks in steps 3 to 5 (SmartScreen will
show "Unknown publisher").

1. Run `target: unsigned`. Fix anything that breaks (build, `installer:check`, smoke install).
2. Finish setup above. Run `target: dry-run`. Watch three things: the TrustedSigning module install,
   that the OIDC session signs, and the `publisherName` in `app-update.yml`.
3. Run `test-feed` with `1.99.0`. On a clean Windows machine (Windows Sandbox or a fresh VM) check:
   SmartScreen and the publisher; the wizard pages (Welcome, Install, AI programs, Finish) with
   neither, one or both programs installed; first run and the program check; the Folder summarizer
   sample; `ns status` in a new terminal; PowerShell tab completion. Confirm the file name,
   `latest.yml` and the installed app's version all say `1.99.0`.
4. Run `test-feed` with `1.99.1`. On the same machine restart the app, confirm **Update Now**
   appears and the update installs and relaunches. Also press **Check for updates** in
   Settings → App, and quit and restart with **Update automatically** off (the default) to see the startup prompt. Then uninstall and check the folder, the PATH
   entry and the shortcuts are gone while app data is kept.
5. In a small PR, add the publisher's name to the README and user guide, decide whether to keep the
   SmartScreen sentence, and optionally add the date to the changelog heading.
6. Merge to `main` and let the automatic release run. Confirm the release has the signed `.exe`, the
   `.blockmap` and `latest.yml`, and that `releases/latest` works.

Test-feed releases don't affect real installs; delete them or leave them.

## Supply chain

- Every action is pinned to a commit SHA; Dependabot proposes updates weekly.
- `electron-builder`, `electron-vite` and `electron-updater` are exact versions.
- The `TrustedSigning` PowerShell module is installed by electron-builder at build time and can't be
  pinned that way (`-MinimumVersion -Force` takes the latest). This is an accepted risk. To close it,
  switch to a `win.signtoolOptions.sign` hook that calls a module saved with
  `Save-Module -RequiredVersion`.

## Keep the publisher the same

`publisherName` is the certificate CN only, set from `SIGN_PUBLISHER`. Installed apps accept an
update only if it's validly signed with that CN, so renewals keep working as long as the CN stays
the same. **Changing the signing identity or CN later breaks updates for every existing install**:
they would have to reinstall by hand. If you must change it, ship a release signed with the old
identity that still accepts the new one first, or tell users to reinstall.

The winget package identifier (`ianlee74.NightShift`) and the installer's `ProductCode` are permanent
too. The uninstall key comes from `appId` (or `nsis.guid`); **changing either makes winget see a
different app** and breaks its tracking as well as in-app updates.
