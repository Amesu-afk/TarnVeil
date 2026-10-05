# v0.4.0 — npm package and recorder example

TarnVeil Denoise is now available as a compiled package on [npm](https://www.npmjs.com/package/tarnveil-denoise).

```sh
npm install tarnveil-denoise
npx tarnveil-denoise-assets public/denoise
```

- ESM and TypeScript declarations, bundled Worker/AudioWorklet, and matching ONNX Runtime 1.29.0 assets.
- Asset helper downloads the v54 model separately and verifies SHA-256.
- Local microphone/file recorder example, lifecycle fixes, and an isolated packed-consumer build check.
- Reproducible aligned v54 demo and corrected EN/RU documentation with fixture-specific results and latency limits.

The model is unchanged: smartnet-v54-psa from [v0.3.0](https://github.com/Amesu-afk/tarnveil-denoise/releases/tag/v0.3.0). This release packages the existing model; it does not claim improved model quality.

Validation: [CI passed for the release source](https://github.com/Amesu-afk/tarnveil-denoise/actions/runs/37362954743). A fresh project installed 0.4.0 from npm, downloaded and verified model assets, passed TypeScript/Vite production builds, and processed the 12-second fixture in Chrome without a runtime failure. This is a file-processing check, not a real-microphone A/B or two-client call measurement.

The package requires 48 kHz and WebAssembly SIMD. Speech can change, some overlapping clicks remain, and mobile performance is unmeasured. Model/DSP delay is 11.33 ms, with additional browser buffering and device/transport latency. [Demo and methodology](https://tarnveil.ru/en/remove-keyboard-noise.html).

Code and weights: Apache-2.0; included ONNX Runtime notices: MIT.

---

Published on 2026-10-05 after maintainer approval: https://github.com/Amesu-afk/tarnveil-denoise/releases/tag/v0.4.0. Tag target: d8acd35e2be288b4acb4593b4ae2be5cf4363898; latest, not a prerelease. Attached tarball: tarnveil-denoise-0.4.0.tgz, 3,656,819 bytes, SHA-256 3221cbc6f6541608236e2cf777ed204dc178c3698f7a01772f1839c8a03ca794, verified against GitHub's asset digest. npm integrity matched the locally packed archive. No new model weights.
