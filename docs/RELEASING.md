# Releasing Night Shift

For the maintainer. Releases are published only by `.github/workflows/release.yml`, when a `vX.Y.Z`
tag is pushed. The workflow builds the installer, signs it if signing is set up, verifies it, and
only then uploads it. Installed apps update from the GitHub Release.

## Signed or unsigned

Releases are **unsigned** until signing is set up. A tag push signs once any `SIGN_*` repository
variable exists (and then fails unless all of them do); with none, it builds unsigned, shows a
warning in the run and adds a SmartScreen note to the release notes. Users then see "Windows
protected your PC" and press **More info → Run anyway**. Updates still work: an unsigned install
has no `publisherName`, so it accepts the next update whether it is signed or not.

To start signing later, do the signing parts of [One-time setup](#one-time-setup) and run
`dry-run` once; the next tag is signed. From then on, keep the same CN (see
[Keep the publisher the same](#keep-the-publisher-the-same)). When you do, put the signing
sentences back in the README, user guide, QUICKSTART, SECURITY.md and website note.

## Every release

1. On a branch from current `main`, run `npm run release:prepare` (or `-- minor`, `-- major` or
   `-- X.Y.Z`). It sets the version and turns `## [Unreleased]` in `CHANGELOG.md` into
   `## [X.Y.Z] - date`, which becomes the release body. It changes nothing if Unreleased is empty.
   Review the notes. On Windows, recreate and review the [website demo](WEBSITE-DEMO.md) against
   this release checkout. Commit the video, captions, poster and screenshots with the release PR,
   then merge it. If `main` has moved and `package.json` conflicts, rebase and run it again.
2. Optional, before tagging: run the one test that talks to the real Claude Code
   (`$env:CLAUDE_LIVE = "1"; npx vitest run test/claude-live.test.ts`) and `npm run e2e`.
3. Tag the commit where `package.json` became X.Y.Z. That is the PR's merge commit, even if later
   merges have already bumped `main`: `git tag vX.Y.Z <sha>`, then `git push origin vX.Y.Z`.
4. Watch Actions → Release. Installed apps pick the release up within about 6 hours. The last step
   of the workflow starts Actions → Pages, which rebuilds the website so its Download button shows
   the new version and file name. Then watch the `winget` job. If it fails, check winget-pkgs for an
   open PR for that version (a re-run can open a duplicate), then re-run it.
5. If a release fails before publishing, nothing is public: fix it on `main` and push the tag again
   only if no release exists. If it fails after publishing: delete the release and the tag, fix,
   bump the version, and tag again. Never re-tag a version once installs may have taken it.
6. Dev builds (`2.0.0-dev.*`) don't update to 2.0.0 by themselves: install it by hand once.

## Version numbers

`.github/workflows/version.yml` (Version) raises the patch number in `package.json` and
`package-lock.json` by one on every push to `main`: 2.0.0, then 2.0.1, and so on. Nobody bumps it
by hand, and PRs shouldn't change `version`.

- A bump never creates a tag or a release. Only the `vX.Y.Z` tag you push does that, so published
  versions can skip numbers (2.0.0 then 2.0.8). The updater and winget only need versions to go up.
- Minor and major are set with `npm run release:prepare -- minor` (or `major`, or `X.Y.Z`).
- A push that already changed the version is not bumped again, which also stops the bot's own commit
  from looping. A push that lowers the version fails the run and nothing is pushed.
- Every user-visible change goes under `## [Unreleased]` in `CHANGELOG.md`.

## What the workflow does

(`version.yml` is separate: on a push to `main` it runs `npm run version:bump`, which uses
`bumpDecision` to decide, then commits `Bump version to X.Y.Z [skip ci]` with the default
`GITHUB_TOKEN`, retrying up to five times from the latest `main`. It uses `npm ci --ignore-scripts`
and has no secrets.)

On a `v*` tag, on `windows-latest`, in the `release` environment:

1. `npm ci`, then `npm run release:check -- vX.Y.Z`: plain tag, equals the `package.json` version,
   non-empty changelog section.
2. **Check signing is set up** (signed runs only): fails with a plain message if a repository
   variable is missing.
3. Typecheck, tests, `npm run installer:programs`, `electron-vite build`.
4. On a signed run, `azure/login` (OIDC), then `electron-builder --win --publish never` with the
   signing overrides and `forceCodeSigning=true`, so a build that can't sign fails. On an unsigned
   run, the same build without them.
5. `npm run installer:check`: no vendor SDK or program, and `resources/app-update.yml` has the feed
   and the `publisherName`.
6. `npm run release:signatures` (signed runs only): every `.exe` in `dist/win-unpacked` and the
   installer is Valid, signed by `SIGN_PUBLISHER` and timestamped.
7. `npm run release:smoke`: silent install, files, PATH, signatures, silent uninstall.
8. `gh release create --verify-tag` with the installer, blockmap, `latest.yml` and the changelog
   notes, then a check that the release has all three and isn't a draft or prerelease.
9. Two later jobs run only after that. `website` starts Actions → Pages. `winget` submits the release
   to winget: only on a tag push and only when the repository variable `WINGET_PACKAGE_ID` is set,
   on `windows-latest` with no checkout and no npm. It downloads a pinned `wingetcreate.exe`,
   checks its SHA-256, and runs `wingetcreate update` to open a PR in `microsoft/winget-pkgs` for
   the installer name the release job reported. It is separate, so a winget failure never changes
   the published release; re-run just that job.

**Run workflow** (Actions → Release → Run workflow) has a `target`:

| Target | Does |
| --- | --- |
| `dry-run` (default) | Signed build and all checks. No upload. The installer is an artifact for 14 days. |
| `unsigned` | No signing, no signature checks, no upload. Exercises the build, `installer:check` and the smoke install. Works before the signing account exists. |
| `test-feed` | Signed once signing is set up (otherwise unsigned), built as the plain `version` input (like `1.99.0`), and uploaded to `ianlee74/night-shift-test-feed`. |

Locally, `npm run dist` builds unsigned into `dist/` and never publishes; `npm run dist:dir` is the
faster unpacked build.

## One-time setup

For an unsigned release you need only step 3 (the `release` environment). Steps 1, 2 and 4 are for
signing; step 5 for the test feed; step 6 for winget.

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
   and tag pattern `v*` only.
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
   3. After `v2.0.0` is public, submit the first version by hand:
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

7. **Version bumps.** If `main` is protected, add `github-actions[bot]` (or a GitHub App) to the
   bypass list, or the Version workflow fails with "main is protected". Re-run it after.

If the first signed dry run shows the OIDC login can't sign (the TrustedSigning module needs an
environment credential), add the app's client secret as the `release` environment secret
`AZURE_CLIENT_SECRET` and pass it, with `AZURE_CLIENT_ID` and `AZURE_TENANT_ID`, as `env` on the
**Build and sign** step only.

## First release checklist

All runs are from `main` (the environment allows nothing else), so fixes land as follow-up PRs.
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
   appears and the update installs and relaunches. Then uninstall and check the folder, the PATH
   entry and the shortcuts are gone while app data is kept.
5. In a small PR, add the publisher's name to the README and user guide, decide whether to keep the
   SmartScreen sentence, and optionally add the date to the changelog heading.
6. Tag `v2.0.0` on `main` and push it. Confirm the release has the signed `.exe`, the `.blockmap` and
   `latest.yml`, and that `releases/latest` works.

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
