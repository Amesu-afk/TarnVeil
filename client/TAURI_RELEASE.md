# Tauri release process

TarnVeil Tauri uses two different Windows signatures:

1. The Tauri updater Ed25519 signature is mandatory and prevents a replaced
   manifest or installer from being accepted by the application.
2. Windows Authenticode identifies the publisher to Windows and SmartScreen. It
   requires a separate code-signing certificate and is not configured yet.

## Signing material

The updater private key and password stay outside the repository:

- `%USERPROFILE%\.tauri\tarnveil-updater.key`
- `%USERPROFILE%\.tauri\tarnveil-updater.password`

Back up both files in a secure password manager or encrypted offline storage.
Losing either one means already installed Tauri clients cannot accept future
updates signed by a replacement key.

The corresponding public key is intentionally stored in `src-tauri/tauri.conf.json`.

## Build

Tauri is the primary Windows download. While legacy Electron clients still need
updates, build both shells in the required order:

```powershell
npm run release:desktop
```

For Tauri-only releases, after Electron support and the compatibility bridge have
been retired:

```powershell
npm run release:tauri
```

This builds the NSIS installer, creates its `.sig`, and updates
`public/tauri-updater.json`. The build fails when the release metadata version,
package version, installer or signature do not match.

Publish these files together:

- `src-tauri/target/release/bundle/nsis/TarnVeil Tauri Beta_<version>_x64-setup.exe`
  as `/download/tarnveil-tauri-setup.exe`;
- `public/tauri-updater.json` as `/tauri-updater.json`.

## Legacy compatibility bridge

Tauri 1.7.6 predates the official updater integration. While those clients remain
in use, Electron and Tauri share the legacy `desktop-release.json` version and
are published together. That lets old Tauri clients install a current release
through its old SHA-256 path. Tauri 1.7.7 and newer use only the signed updater
manifest.

After the adoption window, the legacy `tauri` section, Electron artifacts and their
compatibility hash generation can be removed.
