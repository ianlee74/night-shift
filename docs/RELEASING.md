# Releasing Night Shift

For the maintainer. Releases are published only by `.github/workflows/release.yml`, when a `vX.Y.Z`
tag is pushed. Installed apps update from the GitHub Release.

## Before releasing

- Run the one test that talks to the real Claude Code. It isn't part of `npm test`: it checks the
  model-list handshake and that a bad key gives `signed_out`.

  ```powershell
  $env:CLAUDE_LIVE = "1"; npx vitest run test/claude-live.test.ts
  ```

- Run `npm run e2e`: it builds the app and drives it with Playwright.

## Steps

1. Set the version: `npm version 2.0.0 --no-git-tag-version`. Commit it, then open and merge the PR.
2. Tag the merged commit on `main`: `git tag v2.0.0` and `git push origin v2.0.0`.
3. Watch Actions → Release. It checks the tag, typechecks, tests, builds and publishes the GitHub
   Release with the installer, blockmap and `latest.yml`. Installed apps pick it up within about
   6 hours.
4. To try the build without publishing, run Actions → Release → **Run workflow**. The installer is
   attached to the run as an artifact.
5. The first release from `2.0.0-dev.*`: dev builds don't update to it by themselves, so install it
   by hand once.
6. If a release fails after publishing: delete the release and the tag, fix, bump the version, and
   tag again. Never re-tag the same version once installs may have taken it.

## What the workflow does

On a `v*` tag it runs, in order, on `windows-latest`:

1. **Tag check:** `npm run release:check -- vX.Y.Z` fails unless the tag matches `package.json`'s
   version. You can run it yourself first.
2. `npm run typecheck` and `npm test`.
3. `npm run installer:programs`, then the electron-vite build.
4. **Publish:** `electron-builder --win --publish always` uploads the installer
   (`Night-Shift-Setup-<version>.exe`), its blockmap and `latest.yml`.
5. **`npm run installer:check`:** confirms no vendor SDK or program (Claude Code, Codex) is shipped
   in the installer.
6. **Release check:** the release must have all three assets and must not be a draft or a
   prerelease.

**Run workflow** (`workflow_dispatch`) does the same without publishing and uploads the installer as
the `night-shift-installer` artifact, kept 14 days.

## Local builds

- `npm run dist`: the installer into `dist/`.
- `npm run dist:dir`: an unpacked app into `dist/`, faster.

Neither ever publishes.

## Not signed yet

The installer isn't code-signed, so Windows SmartScreen warns on first run. Signing is tracked in
issue #138; remove this note and the SmartScreen lines in the README and the quick start when it's
done.
