# SmartNet clicks-v1

Ordinary desktop/browser Smart mode selects `smartnet-v54-clicks-v1` with
`protect12-bounded-v1` and integrated speech-protected pause attenuation.
Android's direct system audio path is unchanged.

The checkpoint is the listened repair1600 artifact, SHA256
`622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13`.
Its filename is distinct from the old immutable v54 URL.
Generic Silero VAD is pinned to upstream commit
`60b7ffa243625ebdc1070275a29f18c87843786a`, model SHA256
`1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3`.
Its MIT license is served at `/licenses/silero-vad.txt`.

The gate's baseline decision is the SmartNet auxiliary speech head: four
consecutive probabilities >=0.1,320ms speech-tail protection,5ms fades and18dB
attenuation outside protected speech. Silero VAD0.5 with classifier-only input
gain8 is an optional second opinion; when it is unavailable the gate continues
on the SmartNet head instead of disabling pause protection. The source-clock
reserve adds480 samples to existing playout (49ms measured at48kHz/128-sample
render quanta). Unknown/late/invalid evidence preserves the main model output.
A separate per-call VAD worker is disposed when the microphone node is
disposed; it never enters the main model's idle pool. A bounded16-block VAD
queue resynchronises on overflow, and a failed VAD worker gets one in-place
reconnect before the gate stays on the model head. The optional VAD input uses
a 63-tap anti-alias resampler; its 31-sample FIR delay is compensated with one
32 ms source-block lookahead, without renumbering source sequences. Audio stays
unchanged while that VAD evidence is late. Native helpers that do not recognize
the new checkpoint use the existing WASM fallback.

The QA-only `VITE_PAUSE_GATE_DEEP=1` profile stays at a conservative 24 dB
floor without the extra low shelf; ordinary calls remain at 18 dB. The physical
listening protocol is in `docs/smartnet-qa-24db.md`. A 26 dB variant was screened
in research but showed no audible gain and was not adopted; its record is in
`docs/smartnet-qa-26db.md`. Development
frame diagnostics now retain all three auxiliary probabilities. On eight reused
click scenes the current transient head reached AUC 0.785 overall and 0.785 for
click-vs-no-click during speech; this is calibration evidence only, not a
production click veto or independent acceptance test. Reproduce the measurement
with `npm run smartnet:aux-audit -- --corpus <corpus.json> --model <model.onnx> --out <report.json>`.

The integrated production build matches the accepted isolated prototype
sample-for-sample on seven reused public scenes. This establishes migration
parity, not a new independent quality test or physical call certification.
Prior tests retain limitations in very quiet short speech and clicks during
speech. This release primarily improves pauses and does not claim acoustic
echo removal. No personal voice training or fresh microphone capture.

Deployment requires both pinned ONNX files in `client/smartnet-assets/`.
The tracked `smartnet-v54-clicks-v1.json` sidecar pins the graph shapes, delay,
checkpoint lineage and SHA-256; CI fetches the ignored ONNX asset through
`npm run smartnet:contract:fetch` and the parity tests fail if it is absent.
`deploy/deploy.sh` verifies the sidecar and both local/public ONNX hashes. Rollback uses the
prior client bundle and retained `smartnet-v54-psa.onnx`, whose bytes are not
replaced. Both participants must reload the web client and rejoin the call
to leave already-running old audio workers.
