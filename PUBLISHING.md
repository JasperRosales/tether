# Publishing Tether

Releases are built and published by [`.github/workflows/publish.yml`](.github/workflows/publish.yml). Pushing a tag
like `v0.1.0` builds `tether` for Windows (x64, ARM), macOS (Intel, Apple silicon) and Linux and Alpine (x64, ARM). It
then bundles each binary into a platform-specific VS Code package. A universal package without the binary serves
every other platform. Finally it publishes everything.

## One-time setup

1. **Create the Marketplace publisher.** Sign in with a Microsoft account at
   <https://marketplace.visualstudio.com/manage/createpublisher> and create the publisher **`jasperrosales`**. The ID
   must match `publisher` in `vscode-extension/package.json`.
2. **Allow this repository to publish (Trusted Publishing).** On <https://marketplace.visualstudio.com/manage>, open
   the publisher, go to **Trusted Publishing**, and choose **Create**:
   - Repository owner: `JasperRosales`
   - Repository: `tether`
   - Workflow file: `publish.yml`
   - Environment: leave empty

   No token or secret is needed. GitHub proves to the Marketplace which workflow is running. (Personal access tokens
   for the Marketplace are being retired.)
3. **Optional: Open VSX**, so Cursor, Windsurf and VSCodium users can install it. Make an account at
   <https://open-vsx.org>, sign the publisher agreement, and create an access token. Add the token to this repository
   as the secret `OVSX_PAT` (Settings → Secrets and variables → Actions). Without the secret, that step is skipped.

## Each release

1. Bump the version in `vscode-extension/package.json`, `browser-extension/manifest.json` and `Cargo.toml` (then run
   `cargo build` to update `Cargo.lock`). Add the changes to `vscode-extension/CHANGELOG.md`.
2. Commit, then tag and push:

   ```sh
   git tag v0.1.1
   git push origin main v0.1.1
   ```

3. Watch **Actions → Publish**. It fails early if the tag doesn't match the extension's version. When it finishes,
   the GitHub release has every package and binary. The Marketplace page usually updates within a few minutes.

When the bundled browser extension's version changes, users' copies refresh automatically. VS Code then tells them
to click reload on their browser's Extensions page.

## Building without publishing

Run **Actions → Publish → Run workflow** with *publish* unticked. It builds every package and uploads them as
workflow artifacts, which is useful for testing a package before a release.

## Publishing by hand

The Marketplace also accepts uploads on its website. Download the `.vsix` files (from a release or a build-only run).
Then, on <https://marketplace.visualstudio.com/manage>, choose **New extension → Visual Studio Code** for the first
version, or **Update** afterwards, and upload each file.
