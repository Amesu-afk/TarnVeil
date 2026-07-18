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

For the 1.7.7 compatibility bridge, build both shells in the required order:

```powershell
npm run release:desktop
```

For later Tauri-only releases, after the compatibility bridge is removed:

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

## 1.7.7 compatibility bridge

Tauri 1.7.6 predates the official updater integration. For the 1.7.7 release,
Electron and Tauri therefore share the legacy `desktop-release.json` version and
are published together. That lets Tauri 1.7.6 install 1.7.7 through its old
SHA-256 path once. Tauri 1.7.7 and newer use only the signed updater manifest.

After the 1.7.7 adoption window, the legacy `tauri` section and its compatibility
hash generation can be removed.
