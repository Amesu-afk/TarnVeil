# Native SmartNet (Windows x64)

The desktop shells run the same frozen ONNX checkpoint and recurrent state as
the Web Worker. Analysis, synthesis, 480-sample hops, source clocks and playout
stay in the existing audio pipeline. CPUExecutionProvider uses one inference
thread. There is no Python service or renderer JavaScript relay for audio hops.

Electron transfers a MessagePort to the audio worker and owns a hidden native
stdio helper per worker. Tauri owns a CPU thread and exposes a capability-scoped
binary URI protocol directly to the audio worker. Both use this Rust core.
The installed Electron backend reduces computation time. The installed Tauri
binary URI path was slower than WASM and stays opt-in in development/explicit
QA (`__TARNVEIL_SMARTNET_NATIVE_QA__`); ordinary Tauri releases keep WASM.
Requests, queues, session counts, tensor sizes and response deadlines are bounded.
Model and runtime hashes are checked before loading; the loader accepts only
the known resource filenames. Navigation, window closure and worker failures
release the owned backend.

Run `npm run native:prepare` in `client` before packaging. Cargo and the Windows
C++ build tools are needed on the build machine. The script downloads the
official ONNX Runtime 1.28.0 Windows x64 archive, checks its pinned SHA-256,
builds the helper and stages the DLLs, model and third-party notices. An existing
verified ZIP can be supplied with `--archive=<path>`. Model files come from the
existing `smartnet-assets` directory and must match the pinned hash.

Normal Electron and Tauri packaging includes `smartnet-v54-clicks-v1.onnx`
and the previous `smartnet-v54-psa.onnx`. The current model's native protocol
also carries its three auxiliary logits so the existing pause protection sees
the same speech evidence as the WASM worker. A helper without that capability
is rejected during startup and the worker falls back to WASM.
`--qa-v5` stages the frozen V5 candidate for an explicitly separate QA package;
it does not change the Smart mode default or normal bundle resource allowlist.

A missing or failed native startup falls back to the existing WASM execution
within the worker startup budget. Mid-call failures retain the existing aligned
raw bypass and liveness handling. Web and Android retain their existing paths.

Validation artifacts for the installed shells, waveform parity, transport and
quality probes are under `output/playwright/smart-native-release-2026-10-09`.
Numerical equivalence and local calls do not replace physical microphone,
audible A/B, far-end AEC and independent-device acceptance.
