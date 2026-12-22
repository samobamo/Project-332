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
2. Keep the token out of the repo. Set it only in the terminal you release from.

## Each release

1. Make sure the tests pass:
   ```
   npm test
   npm run test:e2e
   ```
2. Raise `version` in `package.json` (for example 1.0.0 → 1.1.0). The app only
   updates when the published version is higher than the installed one.
3. Commit, then tag the commit with the same version: `git tag v1.1.0`.
4. Build and upload (PowerShell):
   ```
   $env:GH_TOKEN = "<token>"
   npm run release
   ```
   This creates a **draft** release on GitHub with three files:
   `JSON-Config-Editor-Setup-<version>.exe`, its `.blockmap`, and `latest.yml`.
5. On GitHub, open the draft, add release notes and click **Publish release**.
   Installed apps see the update only after the release is published.

## Notes

- Never delete or rename `latest.yml` in a release; it is what installed apps read.
- To build an installer without publishing, use `npm run dist`.
- The installer is not code-signed, so Windows SmartScreen warns when people run
  it. Signing (a certificate or Azure Trusted Signing) removes the warning; decide
  before the first public release, because switching later needs care.
- Version 1.0.0 builds made before auto-update was added cannot update
  themselves; those users install the new version once by hand.
