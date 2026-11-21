# Quiet-input SmartNet experiment

The default application checkpoint remains `smartnet-v54-psa`. The local
`smartnet-quiet-input-candidate` is a separate experiment, not a release decision.

The candidate boosts **features**, not the transmitted audio. A bounded per-frame
gain conditions the long and fine spectral features; the predicted mask is still
applied to the original fine spectrum. The graph runs one inference and retains
the production 304-sample synthesis delay. At reset it initializes recurrent
memory normally and passes the original spectrum for the first hop, preventing
spectral edge errors from becoming a loud startup pop.

The training objective gives quiet examples energy-relative weight, emphasizes
bins dominated by transient noise, includes clean-speech examples, and anchors
normal-level behavior to the original model. Native checkpoint parity is checked
against the shipped ONNX before training. Keep the experiment's architecture
wrapper (`quiet_input_model.py`) when exporting its checkpoint; the weights alone
do not describe feature conditioning or reset protection.

Reproduce the pilot with the existing training environment:

```powershell
E:/TarnVeil_GTCRN_Training/env/Scripts/python.exe -B smartnet/demo/train_quiet_input.py `
  --project-root E:/TarnVeil_GTCRN_Training/smartnet `
  --checkpoint E:/TarnVeil_GTCRN_Training/smartnet/runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt `
  --corpus output/playwright/smart-quality-2026-10-05/corpus.json `
  --output output/playwright/quiet-input-reproduction `
  --steps 2000

node client/scripts/smartnet-quality-audit.mjs `
  --cases output/playwright/smart-quality-2026-10-05/audit-cases.json `
  --model client/smartnet-assets/smartnet-quiet-input-candidate.onnx `
  --out output/playwright/quiet-input-quality
```

The audit uses production STFT and WASM, fixed alignment, clean-speech fidelity,
pause residuals, and residual error in overlapping transient windows. Run the
same cases against the default checkpoint. The metric in overlapping windows
includes both residual noise and speech damage; it is not a pure isolated-noise
measurement. Record model/source hashes and use the same playback gain for A/B.

The pilot excludes its evaluation source files from fine-tuning. This is not a
device-disjoint claim, and it does not prove that files were unseen by the original
v54 training. Some mouse/pause and normal-level results regress. Do not promote
the candidate merely on these metrics: compare real-device, blind A/B recordings,
including quiet consonants, voice onsets, mouse/keyboard overlap and pauses.

## Release-preparation candidate v5 (2026-10-05)

**Execution checks pass; quality acceptance remains open.** The production
default stays `smartnet-v54-psa`; nothing has been published. The user tested a physical microphone and reported remaining mouse clicks mainly
over speech. Saved raw/default/V5 WAVs were verified and reproduced; no preferred
A/B variant was specified. See the mouse-finish report for follow-up experiments.

V5 restores `decoder3.*` and `mask_head.*` from the original v54 checkpoint in
V4, retaining the other V4 weights and causal held-level conditioning. It is a
single streaming graph with no new inference, lookahead or audio buffer. Six
tensors are restored. `restore_balanced_modules.py` records the parent hashes,
validates configuration/state compatibility and exports the graph. Repeating
that export produced the exact selected ONNX SHA-256:
`ddbd499da622d7017316407e7ab9fad310777b0338e7910c70ea3bfaa54b5b44`.

Sixteen alternatives were screened on the previous 195 comparisons, now
development data. Five frozen-weight level guards, four new training
checkpoints, four V4 feature targets and three restoration scopes were checked.
The selected variant has 169 strict wins and 20 regressions against default,
versus V4's 164 wins and 22 regressions. Direct V5/V4 comparisons still have
109 regressions across separate indicators: this is not uniform improvement.

Selection was frozen before examining another 54 comparisons (18 scenes at
three levels). V5 has 49 strict wins, 51 cases without material regression,
54 SI-SDR wins and a median SI-SDR delta of +3.17 dB against default. Two small
pause regressions are -0.134/-0.263 dB; a third case fails voice-level
preservation. Speakers p266/p269/p274/p286/p306/p329 and the actual source files
are absent from the ten checked fine-tuning manifests. Exposure in original
v54 training and physical-device independence remain unknown.

Normal-level `archive-mouse` pause noise attenuation is still a blocking
tradeoff: default 28.47 dB, V4 15.39 dB, V5 17.48 dB. The frozen-mask component
diagnostic indicates a tradeoff, but cannot uniquely separate nonlinear output
noise and voice: exact clean reconstruction can contain cancelling attributed
components. Do not treat its overlap values as uniquely measured residual noise.
The user also reported audible clicks; overall speech scores do not remove that
listening limitation.

All 249 comparisons used production streaming WASM. Native/WASM metric error
is below 4.03e-5 dB. All 195 archived baseline WAV scores were reproduced
against the current sources. Ten browser Worker WAV outputs matched controls
bit for bit. Separate 21-second Worklet runs with quiet/normal/quiet level
transitions had four default underruns and zero candidate underruns, final
queue depth one, with no runtime failure or nonfinite output. These short local
runs do not establish lower full-call latency; synthesis remains 304 samples.

An in-flight inference/reset race was reproduced with two failing tests and
fixed in the Worker. State generations discard old results and rejections,
preventing pre-reset audio/state from returning or causing a stale failure.
All 95 audio tests, typecheck and the production build passed after the fix.

Checkpoint reload/export now respect saved `feature_gain`; interpolation
rejects incompatible feature configurations. Wave-tail training now uses the
explicit regression weight while preserving its previous default of 6.

Quality-audit resumption binds model, cases, DSP, metrics and levels to hashes;
saved source/output hashes are verified before reuse. Four focused checks
passed: changed identity, changed WAV and changed source hash are rejected,
while all 195 valid completed outputs resume with no new frame inference.

`http://127.0.0.1:5190/quality/MIC.html` records only on a user click. Both
models process the same captured source, with verified model hashes, shared
playback gain and alignment, randomized A/B and one downloadable ZIP containing
raw input, both outputs and metadata. ZIP CRC/hash/sample counts and the file
input UI flow passed; width 1440/768/390/320 px has no overflow. No physical mic
recording, subjective listening, AEC, Android or two-client TarnMedia timing is
claimed. All detailed results and the frozen candidate are saved under
`output/playwright/smart-release-prep-2026-10-05`.

Reproduce the selected graph without changing the default or listening page:

```powershell
E:/TarnVeil_GTCRN_Training/env/Scripts/python.exe -B smartnet/demo/restore_balanced_modules.py `
  --project-root E:/TarnVeil_GTCRN_Training/smartnet `
  --candidate output/playwright/smart-click-guard-2026-10-05/candidate.pt `
  --original E:/TarnVeil_GTCRN_Training/smartnet/runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt `
  --scope last --output output/playwright/v5-reproduction/candidate.pt
```

## Balanced candidate v2 (2026-10-05)

`smartnet-balanced-candidate` is another isolated model. It keeps a causal input
level envelope alongside the GRU state (513 values, rather than 512). Use
`LevelConditionedSmartNet` to export its weights. A frame-by-frame implementation
and the chunked GPU screen agree numerically; the production Worker reads the
state width from ONNX metadata. Recent input level decays by .995 per 10 ms hop,
preventing immediate feature amplification between words. This does not buffer
audio, but it deliberately slows gain adaptation after a level decrease.

`train_balanced_input.py` trains normal and attenuated examples, clean speech,
noise-only segments and pauses. It penalizes per-frame regressions against the
shipped teacher using clean targets. Additional VCTK speakers are excluded before
training, alongside the original evaluation source files. Original v54 training
exposure and physical-device independence remain unknown. The selected lineage
is the original 2000-step quiet pilot, 4000 balanced steps, then 2000 held-level
steps; attempting 8000/10000 steps did not improve the strict selection criterion.

Reproduce the held-level stage after the pilot and balanced warmup:

```powershell
E:/TarnVeil_GTCRN_Training/env/Scripts/python.exe -B smartnet/demo/train_balanced_input.py `
  --project-root E:/TarnVeil_GTCRN_Training/smartnet `
  --checkpoint E:/TarnVeil_GTCRN_Training/smartnet/runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt `
  --resume output/playwright/smart-balanced-2026-10-05/training/balanced-4000.pt `
  --exclude-corpus output/playwright/smart-quality-2026-10-05/corpus.json `
  --exclude-corpus output/playwright/smart-balanced-2026-10-05/fresh/corpus.json `
  --output output/playwright/balanced-reproduction `
  --steps 2000 --conditioning held-level --regression-scope frame --regression-weight 6
```

`make_balanced_holdout.py` freezes fresh cases before training. The frame cache
and `screen_balanced_checkpoint.py` accelerate checkpoint selection; selected
graphs must still pass `smartnet-quality-audit.mjs` in streaming WASM.
`check_balanced_export.py` checks chunk/stream equivalence, native/export parity,
reset passthrough, silence, and carried level state. Quality metrics use a fixed
304-sample delay and do not tune alignment for the candidate. Strict comparison
also checks pause residuals, median and lower-decile overlap errors, signal gain
and peak safety rather than trusting SI-SDR alone.

On the original 33 comparisons, strict wins increased from 18 for the quiet pilot
to 27 for v2. The enlarged 87 comparisons (29 scenes at three levels) have 84
SI-SDR wins but only 61 wins across all quality gates. Some mouse, overlap-tail,
gain and one quiet clean-speech case still regress. These results do **not** meet
the requested everywhere-win criterion. The default checkpoint stays unchanged;
the report and blind A/B include failures. No model has been published.

An experimental Worker warmup was tested and removed. Its repeated Worklet run
did not establish a reliable queue/underrun improvement. The unchanged Worker
produces bit-identical output to Node WASM for the selected graph, but real-time
queue depth varied across runs; no lower end-to-end call latency is claimed.

## Waveform-tail candidate v3 (2026-10-05)

`wave_tail_loss.py` adds differentiable synthesis on the production fine Hann
grid and waveform supervision in 20 ms windows. Average error, the worst fifth
of windows, weak speech in noisy pauses, projected voice gain and positive
regressions against the default and v2 are constrained together. Training-only
component penalties decompose the mixture's predicted mask into passed speech
and residual noise; running the model separately on clean speech would not be
the same decomposition. `check_wave_tail_loss.py` verifies synthesis identity
against production FFT and finite, nonzero gradients, including the component
branch. All these losses are training-only: they add no runtime inference or
lookahead. The conditioned architecture and 304-sample synthesis delay remain.

The selected checkpoint is v2 followed by 2000 waveform-tail steps, learning
rate 5e-6, seed 20261007, crops 1.5 seconds. It preserves the frozen default and
v2; no component penalty is enabled in this selected run. Attempts at 4000/6000
waveform steps, 2000/4000 component steps, 25% weight interpolation and another
2000 gentle steps were retained as experiments but rejected.
`blend_balanced_checkpoints.py` interpolates compatible nearby weights into one runtime model;
it does not run two models. Nonfinite gradients abort training.

The previous 87 comparisons are now development data. Regressions against the
default dropped 23 to 12, strict wins increased 61 to 70. Twelve prior failures
pass but one new quiet mouse failure appears. Mouse noise can get worse despite
better preservation of speech; the conditional component report records this
tradeoff explicitly. Direct comparison with v2 has 35 regressions /87, so this
candidate does not dominate v2 either.

A frozen independent set of 18 constructed scenes from six further speakers
at three levels gives 54 comparisons: default-relative regressions 13 to 11,
strict wins 40 to 41. These speakers and source files are excluded from all
three new training runs; original v54 exposure remains unknown. The checkpoint
was selected before those results were inspected. Future tuning on that set
would require another independent holdout.

All 141 results use production streaming WASM; GPU selection and final WASM
metrics agree within 4.33e-5 dB. Ten production browser Worker outputs are
bit-identical to control WAVs. Separate 21-second Worklet runs with level
transitions showed finite output and no runtime failures: default had five
underruns, candidate zero, both ended at queue depth one. That one run does not
establish lower full-call latency or physical-device quality. The default is
unchanged; report, source/checkpoint hashes, rejected runs and blind A/B are in
`output/playwright/smart-tail-2026-10-05`. No update was published.

Reproduce the selected training stage using the same parent/resume/exclusions
as `training/training-result.json`, plus:

```text
--objective wave-tail
--preserve-checkpoint output/playwright/smart-balanced-2026-10-05/held-training/balanced-2000.pt
--conditioning held-level --segment-seconds 1.5
--learning-rate 0.000005 --seed 20261007 --steps 2000
--exclude-corpus output/playwright/smart-tail-2026-10-05/holdout/corpus.json
```

## Bin-guard research candidate v4 (2026-10-05)

This is a partial quiet-speech improvement, **not an accepted general replacement
for v3**. The production default stays `smartnet-v54-psa`. On the combined 141
development comparisons, default-relative regressions decreased 23 to 17 and
strict wins increased 111 to 119. On another frozen 54-comparison holdout,
regressions decreased 8 to 5 and strict wins increased 44 to 45. These are 65
source scenes at three input levels, not 195 independent recordings. Some mouse
clicks became worse: normal-level `archive-mouse` pause noise attenuation fell
from 17.39 to 15.39 dB. Direct v4/v3 comparisons still have 46 regressions /141
and 12 /54 across the separate quality indicators.

`bin_guard_loss.py` uses known clean/noise sources to protect noise-dominated
and speech-dominated FFT bins against the frozen default and v3 teachers. Its
mean and worst-five-percent penalties are training-only. The `click-guard`
augmentation keeps normal/quiet clean/noisy strata, samples mice more often and
anchors excerpts to actual noise events. Defaults preserve the earlier balanced
profile and its random selection order. `check_bin_guard_loss.py` verifies
silence, identity, regression gradients and input-level invariance.

Three runs screened ten checkpoints: 4000 click-guard steps, 4000 weak-click-guard
steps and 2000 steps training only `mask_head`. The latter changed exactly two
state-dictionary entries, 1446 parameters. An analysis of 120 excerpts from 30
noise files found that the previous percentile normalization pushed 44.2% to
the maximum .25 peak. A weak-click profile with log-uniform .004-.20 noise peaks
and more noise-only examples reduced that sampling bias, but did not establish
better mouse suppression. Its later checkpoints were rejected.

The first 1000-step checkpoint was frozen for independent validation before
examining the new holdout. Speakers p239/p245/p246/p247/p248/p254 and their source
files were excluded from all three runs and the checked preceding fine-tunings.
Exposure during original v54 training is unknown. The previous 54 holdout cases
are now development data because they were used in selection.

All 195 outputs were checked with production streaming WASM; native-selection
metric differences stayed below 3.74e-5 dB. Export/state/reset/silence checks
passed on 384 frames. Ten browser Worker outputs were bit-identical to controls.
Separate 21-second Worklet runs had five underruns for default and two for v4,
with final queue depths one and two respectively: this does not demonstrate
lower latency. No inference, lookahead or buffer was added; synthesis delay
remains 304 samples. The blind ten-clip A/B page passed playback/switching and
viewport checks at 1440/768/390/320 px. Physical microphone, AEC, Android,
two-client TarnMedia timing and subjective listening remain unverified.

Outputs, rejected checkpoints, provenance and the explicit selection status are
in `output/playwright/smart-click-guard-2026-10-05`. Neither v3 nor the default
was replaced. No update was published. Reproduce the selected additional stage:

```powershell
E:/TarnVeil_GTCRN_Training/env/Scripts/python.exe -B smartnet/demo/train_balanced_input.py `
  --project-root E:/TarnVeil_GTCRN_Training/smartnet `
  --checkpoint E:/TarnVeil_GTCRN_Training/smartnet/runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt `
  --resume output/playwright/smart-tail-2026-10-05/candidate.pt `
  --preserve-checkpoint output/playwright/smart-tail-2026-10-05/candidate.pt `
  --exclude-corpus output/playwright/smart-quality-2026-10-05/corpus.json `
  --exclude-corpus output/playwright/smart-balanced-2026-10-05/fresh/corpus.json `
  --exclude-corpus output/playwright/smart-tail-2026-10-05/holdout/corpus.json `
  --exclude-corpus output/playwright/smart-click-guard-2026-10-05/holdout/corpus.json `
  --output output/playwright/click-guard-reproduction `
  --objective wave-tail --conditioning held-level --regression-scope frame `
  --regression-weight 6 --learning-rate 0.000003 --seed 20261009 `
  --segment-seconds 1.5 --bin-guard-weight 3 --augmentation-profile click-guard `
  --checkpoint-every 1000 --steps 1000
```
