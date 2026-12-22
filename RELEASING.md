# Releasing a new version

Installed copies of the app check GitHub Releases for updates every 4 hours
(and at startup), download a newer version in the background, and install it
when the app closes. Users can also click **Restart now** in the status bar.

Update settings live in `package.json` → `build.publish` (GitHub owner and repo).
Updates only work in installed builds; `npm start` and the e2e tests never check.

## One-time setup

1. Create a GitHub token that can write releases:
   GitHub → Settings → Developer settings → Personal access tokens →
   fine-grained token, repository access to the release repo,
   permission **Contents: Read and write**.
2. Save it in your Windows user settings (run once, in your own PowerShell window),
   never in the repo:
   ```
   [Environment]::SetEnvironmentVariable('GH_TOKEN', '<token>', 'User')
   ```

## Each release

1. Make sure the tests pass:
   ```
   npm test
   npm run test:e2e
   ```
2. Raise `version` in `package.json` (for example 1.0.0 → 1.1.0). The app only
   updates when the published version is higher than the installed one.
3. Commit and push (`git push`). The script refuses to run with uncommitted or
   unpushed changes, so the release always matches what is on GitHub.
4. Build and upload (PowerShell):
   ```
   $env:GH_TOKEN = [Environment]::GetEnvironmentVariable('GH_TOKEN', 'User')
   npm run release
   ```
   `scripts/release.js` creates the **draft** release first, then runs electron-builder,
   then checks that the draft has exactly these three files and that they match `dist/`:
   `JSON-Config-Editor-Setup-<version>.exe`, its `.blockmap`, and `latest.yml`.
   It stops if the version is already published, or if there is more than one draft for it.

   > **⚠ Don't publish the draft while the script is running.** The draft appears on
   > GitHub as soon as the script starts but stays empty until the build finishes, which
   > takes a few minutes. electron-builder only uploads into drafts, so if the release is
   > published before then, it skips all three files and the release goes out empty
   > (this happened with v1.0.1). Wait until the script ends with
   > `✔ Draft v<version> has all 3 files and they match dist/`.
5. On GitHub, open the draft, check that it lists the installer, the `.blockmap` and
   `latest.yml`, add release notes and click **Publish release**.
   GitHub creates the `v<version>` tag then. Installed apps see the update only after
   the release is published.

To re-check a release against the local `dist/` folder without changing anything:
`npm run release -- --check`.

### If a release was published without its files

The files are still in `dist/`. On GitHub, edit the release, drag in
`JSON-Config-Editor-Setup-<version>.exe`, its `.blockmap` and `latest.yml` (don't
rename them), wait for the uploads to finish and click **Update release**. Then run
`npm run release -- --check` to confirm all three files are there.

## Notes

- Never delete or rename `latest.yml` in a release; it is what installed apps read.
- Don't run `electron-builder --publish always` directly: when no draft exists yet, its
  parallel uploads each create their own release and split the files across duplicates.
- To build an installer without publishing, use `npm run dist`.
- The installer is not code-signed, so Windows SmartScreen warns when people run
  it. Signing (a certificate or Azure Trusted Signing) removes the warning; decide
  before the first public release, because switching later needs care.
- Version 1.0.0 builds made before auto-update was added cannot update
  themselves; those users install the new version once by hand.
