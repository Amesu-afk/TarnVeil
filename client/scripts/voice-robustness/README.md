# Generic click and return-echo research

Research runners only; none of these modules is imported by the application.
No personal voice enrollment, mouse template fitting, promotion or deployment.
Public samples are processed locally.

Current final-holdout status, 29 November 2026: p268/p269/p270 and the four old
excluded mouse sources are no longer fresh; later ERB training/evaluation consumed
them. p295/p300/p302 also have historical training references and are not accepted
as the final speaker reserve. An expanded audit of all 109 local VCTK speakers
across 164 manifests found no speaker with zero real references, so no acceptable
final-only speaker set is currently verified. The four provisional mouse sources
remain freesound_154759/208204/210383/213004. No final audio has been generated or
opened for inference. Both transient-veto development
prototypes failed their conservative gates, so no threshold/model selection was
attempted on a final set. See `docs/smartnet-holdout-policy.md`; historical notes
below retain their original, now-outdated freshness claims.

Pretrained generative reference, 26 October 2026:
`voice-pretrained-storm-reference-20261026` processes four existing 12-second
regression excerpts (mouse + speech, keyboard + speech, quiet speech, plosives),
each with one second of right context. No new training or final-pack inference.
Official StoRM VoiceBank/DEMAND weights, author source commit
257e9636a7251ca40aa200753d5c0fe918e31879, checkpoint SHA256
bebafe6902ed3f6dd750093e02001ed3da36b54569f6e6ed63824c2fb0ac9a77
(locally recorded digest; no author-published digest located). All state tensors
load strictly with weights_only=True; only the reviewed SpecsDataModule global
is allowlisted. Evaluation EMA is copied exactly. Original inference methods,
STFT transforms and sampler are selected without training/telemetry imports;
the unchanged author native PyTorch FIR runs on CUDA instead of compiled ops.
Three STFT roundtrips preserve edges and lengths within 8.95e-8 PCM, FIR checks
match an independent implementation and CPU/CUDA, and the resampling impulse
stays on the original clock. Digital zero explicitly bypasses the wrapper's
peak division; this is not a neural-silence claim. Actual noise inference is
finite. Sampler: reverse_diffusion + ALD, N=50, one corrector step, SNR=0.5.
The model runs at 16 kHz (bandwidth up to 8 kHz). Primary E/F listening compares
against the current SmartNet after the SAME 48->16->48 kHz polyphase resampling;
raw-bandlimited and original 48 kHz SmartNet controls are retained. Same E/F
mapping across four excerpts, one gain per set, common 10 ms edge fades. The
listener key must not be printed until BOTH click and speech ratings arrive.
Inference takes about 41 seconds per 13-second input on the local RTX 3070:
this is a noncausal offline quality reference, not a live-call candidate.
Current baseline covers the shipped neural stage and quiet guard, not full
Smart mode, AEC, codec/network or device qualification. Human feedback now
exists for real-11 (12s speech + mouse): fewer clicks in F, speech approximately
equal. F was current SmartNet resampled to 16 kHz; E was StoRM. Both ratings
preceded key opening. This reference is not accepted as an improvement on that
excerpt. The other three clips remain unrated and their shared model mapping
is now disclosed. No population-wide quality claim, accepted improvement,
application change, deployment, or user-audio upload.
Use run-storm-reference.py preflight/prepare/run --root <new-experiment-folder>;
retain the pinned vendor source, checkpoint provenance and optional runtime.

Independent pretrained reference,25October2026:
`voice-pretrained-mossformer-reference-20261025` runs published MossFormer2_SE_48K
without fitting weights,after the user preferred CURRENT SmartNet on the mouse
excerpt with approximately equal speech. The reference has55262170parameters;
source commit6b3774dc79c46ae8bed2a4fa5f706f0ac8c75c61,HFmodel commit
eff8c97925c8bec812af707814b3e5d777fd4503,221552019-byte checkpointSHA256
03692b9f773bbd6bb43b9c5a41f96b1e28affd66e13796b7bec66ad3d8b227c6.
Code/model licenses are recorded asApache2.0. The checkpoint loads weights-only
and strictly into the upstream TestNet used by the official wrapper.
Only reviewed upstream decoder/STFT/feature functions are selected. With no
matching Torchaudio2.12.1binary,the official2.11.0CPU wheel's pure-Torch
Kaldi fbank/delta sources are used via an explicit limited feature adapter;
no incompatible binary or global Torch downgrade. Rotary0.8.3/torchinfo1.8.0
live in an isolated optional runtime. The public DataReader does NOT use
audio_norm for this model;internal32768scale is restored. Author4s segmented
decode is forced,4s zeros flush the last discarded0.5s,then output is cropped
by the original clock. Identity masks preserve12347andlong partial tails
(max4.38e-8PCM)and actual zero input stays exactly zero. This is NONCAUSAL/
OFFLINE reference quality,not a deployable low-latency phone/browser model.
ALL16local regression recordings were processed;originals,current baseline,
weights and normalizer scales are preserved. No user audio upload or training.
New C/D labels are CONSISTENT across all four12s listening excerpts. Key hash
is fixed before inference and the key MUST NOT be printed before both noise
and speech ratings. Playback-only10ms common edge fades have a separate
presented-listening-profile manifest;full outputs and unfaded clips remain.
Raw-relative statistics cannot establish separated click attenuation on these
unreferenced mixtures. Listener ratings pending,no acceptance/app change,and
the separate final pack remains not_prepared. No new training was queued.

Reference listener feedback:in real-11the user heard fewer clicks inD and
approximately equal speech. D was CURRENT SmartNet,C MossFormer. Both dimensions
were obtained before the key lookup/printing. This is one informal regression
excerpt,not proof about the other15files. MossFormer is not demonstrated as a
better replacement/teacher;no deployment or distillation is admitted from this.
`voice-smartnet-postfilter-probe-20261025` then reused all72frozen current-model
ONNX spectra to isolate the quiet guard and test a published noise-mask
postfilter at beta0.02/0.1 BEFORE the unchanged guard. All72control WAVs match
the cache byte-for-byte. No guard gives0dB median event-error gain on this set.
Postfilter presets worsen median event error(-0.085/-0.215dB),peak error
(-0.050/-0.141dB)and some clean-speech checks. Both declared screens fail.
Three math contracts verify identity,phase/no-energy-increase and no temporal
dependency;these do not establish speech quality. Original qualification gates
are separate. This rejects the tested presets and provides no justification
for removing the guard;it is not proof that the guard can never matter on any
new microphone. No NN training,app changes or fresh qualification consumption.

Clean-SI full comparison completed,25October2026: both2000-step branches and
all144-case/30s checks finished with exactly matched sampler/RNG states.
Paired changed-control full-event gains were+0.083dB on fresh-keyboard24,
+0.012on previously evaluated9017,+0.037on known72,+0.172on new24. No group
passed all original gates;weights remain unaccepted. The15dB hard-example
result did not transfer at that magnitude. No subsequent training was queued.

`voice-real-recordings-clean-si-20261025` then processed ALL16existing local
48kHz mono FLOAT recordings(~9.41min),current shipped SmartNet versus the
completed clean-si-off2000candidate. Original inputs and both models remain
unchanged. The shared ACTUAL client STFT/quiet guard/synthesis uses fixed304
alignment,full prefixes and tail flush. Native candidate state streams without
resets inside a recording;whole/split and posthoc chunk50/100checks on four
complete listening recordings passed the frozen PCM2e-6/relativeRMS1e-5 limits
(maximum observed full-recording difference2.98e-8). Raw-grid parity is exact.
All32full outputs and12shared-gain listening WAVs are finite/aligned;human
ratings are pending. A/B mappings vary by recording and stay in listening-key.
Partial human feedback now exists for real-11(12s speech+mouse):fewer clicks inA,
speech approximately equal. A was CURRENT SmartNet,B the new candidate. The
candidate is not accepted:all numeric groups still fail and this rated excerpt
does not improve click removal. Other excerpts remain unrated;equal relative
speech is not proof of perfect fidelity. Noise rating preceded key lookup,but
the assistant's tool output exposed the key before the speech response,so
strict listener blinding for that dimension is not guaranteed. No fresh final
pack was consumed. See human-feedback.json and admission-decision.json.
No private audio was trained or uploaded in this evaluation. Earlier exposure
and semantic labels are unreviewed,so this is REGRESSION,not a new blind dataset.
There is NO isolated clean target for real mixtures;RMS/projection/error-to-raw
statistics are descriptive and cannot establish isolated click suppression.
The current neural-stage profile omits pauseSuppression/Silero,extra click DSP,
captureAEC,leveler,comfort,codec/network and actual Worklet scheduling;do not
present these saved files as a full Smart-mode call or hardware certification.
The separate final source pack is still not_prepared and was not opened.

Evaluation separation policy,25October2026: `voice-evaluation-protocol-20261025`
records the current80-speaker training pool and conservative source references
from97corpus/cases/older-reserve metadata files. This bounded audit is NOT a
complete historical exposure proof. The old144cases stay development/regression.
The16local48kHz mono captures(~9.41min)were inventoried by headers/byte hashes
only,excluded verbatim from the current training pool,and marked regression-only
with unknown earlier exposure. No private audio was inferred,uploaded or trained.
`voice_eval_policy.py` rejects duplicate content,same speakers(including ID
aliases),same recording-family aliases,and unreviewed provenance/history. It
does not certify new devices when physical device IDs are unknown. A one-time
qualification state binds source-manifest/protocol/model hashes and is exposed
BEFORE inference,even if the run later fails. Seven contracts passed. These are
helper functions for the FUTURE qualification runner,not a retrofit into the
active A/B. `final-pack-state.json` is deliberately `not_prepared`:new sources,
full provenance review,a sealed pack and its inference wrapper remain required.
Do not call the candidate p295/p300/p302speakers fresh just from training exclusion.

Paired-clean SI investigation,25October2026: the LR A/B completed with no accepted
improvement(paired high-low fresh-keyboard+0.014dB,previously tested9017-0.114dB).
Two finite train-only investigations followed. `voice-erb-hard-loss-probe-20261025`
used200updates per control/no-asym/event-only on the two weak fixed examples.
Removing asymmetry did not unblock the hardest click;event-only reached15.8/17.4dB
but damaged clean speech and forgot other examples. `voice-erb-hard-si-probe-20261025`
then compared control/no-si/clean-si-off,with its initial2-arm plan/code retained
before a pre-training3-arm revision. Local SI parameter gradients were dominated
by paired-clean speech(norm19.17/53.50versus mixtures0.27/2.47). On the hardest
example,control gained0.074dB and clean-si-off15.507dB. BOTH were trained on only
two examples and forgot other30already-trained mixtures(median-6.18/-5.69dB).
These weights are not quality candidates. CUDA control repeats differed on the
second example;no bit-exact training or population-level causal claim is made.

The active `voice-erb-clean-si-ab-20261025` tests ONLY paired-clean SI weight1->0
on the81.38h pool,starting from full noise-normalized2000 BEFORE memorization.
All1784358parameters,fresh AdamW,LR2e-5,seed2026102505,6x4effective24tracks,4s
segments,original variable histories,sampling and five other losses remain the
same. `speech_si_loss` retains the original valid-track denominator,so mixtures
are not upweighted. Default1returns the historical SI calculation directly.
CPU contracts check exact legacy value/gradient,unchanged mixture derivatives,
zero paired-clean SI derivative and silence. Existing context/event contracts
and one-variable/final-evaluation contracts passed. Native preflight passed,
including actual and controlled50dB waveform derivatives and finite updates.
The first preflight incorrectly required a nonzero old gradient on an arbitrary
clean clip already capped at60dB;failed assumption/code/plans are retained in
`preflight-revision-1`. The corrected preflight keeps strict unchanged-mixture
and zero-new-clean checks and separately exercises a nonzero old derivative.
No optimizer updates preceded either protocol revision. GPU checks use declared
tolerances,not bit parity. All144assessment cases remain reused development;
final evaluations and30s neural stress follow both2000-step runs. Original
quality gates,production model and prior artifacts are retained.

Learning-rate A/B,25October2026: `voice-erb-lr-ab-20261025` compares2e-5and1e-4
on the81.38h audited pool,starting from the completed full noise-normalized2000
checkpoint BEFORE the32-mixture memorization run. Both branches use fresh full
AdamW,seed2026102502,the same six losses and weights,all1784358parameters,
physical6tracks with accumulation4,and4s segments with the original variable
0.05-6s cold/zero/noise/speech histories. Plans must be identical after removing
the two LR metadata fields;3contracts reject hidden loss/seed/context changes.
The2existing final-only/listening contracts also pass. Native GPU preflight
used exactly the same train-only fixture and initial tensors;both rates have
finite encoder/GRU gradients and updates,with about1.97GB peak allocation.
The one-step smoke models are discarded. Fixed2000updates per branch,development
evaluations at500/2000,then144-case final and30s neural-state checks after both
weights are fixed. ALL144cases are reused development,including the previously
evaluated speaker9017;training exclusion does not make this a fresh blind test.
Six matched listening IDs are frozen before training,with one gain shared by
raw/shipping/parent/low/high/reference. Fresh-code reports explicitly preserve
this exposure history. The new NTFS-compressed output directory and a3GiB
minimum-free-space guard limit disk use;no artifacts or datasets are deleted.
Original quality thresholds,shipping model and prior experiments are retained.

Fixed ERB memorization,25October2026: `voice-erb-fixed-learning-20261025`
completed1000updates on exactly32retained TRAIN mixtures,8paired-clean and8noise-only controls.
Mouse/keyboard and normal/quiet speech are balanced,and the strongest noise peak
must overlap active speech. These are deliberately selected toy examples,not a
representative validation set. The pool is the audited full-study training pool;
the withheld Hi-Fi reader9017 and all development targets remain excluded.
All1784358parameters start from the completed noise-normalized full checkpoint
`1307f51a73a7229065820e06a0db667fbd54598bb31f1f13222cba630185e624`.
Fresh AdamW,constantLR1e-4(instead of2e-5),physical6tracks with accumulation4,
1000updates;the same six loss terms and coefficients remain unchanged.
Eight fixed packs alternate in halves;each has1s digital-zero history and4s
current audio. No new mixtures are sampled after freezing. Snapshots0/100/250/
500/750/1000measure memorization,then0s/6s histories probe the same examples.
The primary diagnostic needs median>=3dB,each noise-type median>=3dB,andP10>=0
of FULL event error gain versus raw. Clean NMSE/projection checks are separate,
predeclared diagnostics;none replaces the original application quality gates.
The six weighted parameter gradients are averaged over all8packs at start/end;
cosines expose local conflicts,not causal proof or an Adam-update prediction.
Three metric/data/gradient contracts passed. Native Torch PCM retains304sample
alignment;no new browser/device certification,heldout inference or promotion.
Final full-event error median versus raw is7.050dB(initial1.665),mouse5.739,
keyboard8.860,P10=3.200. Minimum memorization and absolute clean diagnostics pass
also with0s/6s pre-roll. Two mouse examples still have<0.5dB gain;the result is
not perfect memorization or generalization. The asymmetric spectral gradient
locally conflicts with event correction(cosine-0.211initial,-0.461final),but the
TOTAL gradient remains aligned(+0.666,+0.273);this is not causal attribution.
`diagnostic-report.md` contains the curve,all loss gradients,and the worst final
example of each noise type.24matched WAV files were checked finite/48kHz/4s and
bounded under a shared gain. Frozen plans/code,parent checkpoint and shipping
model hashes remain unchanged. No further training was automatically started.

Full-network continuation,25October2026: the146-parameter loss A/B completed.
Sampler states matched exactly;noise normalization did not improve the new
keyboard group(paired median-0.0199dB versus control). No failed branch promoted.
The active study is now `voice-erb-full-ab-20261025`: BOTH branches train ALL
1784358parameters from identical phase1000weights with fresh full AdamW,LR2e-5,
2000updates each,checkpoints500/1000/2000. Context,seed,data and optimizer setup
match;only event loss differs. This tests the normalization with an unfrozen
network,not a claim that the earlier146-parameter result transfers to it.

The actual pool is81.379hours/100199speech files/80published speakers. A further
6083Hi-Fi files(5.390hours)from a book below16kHz published bandwidth were removed
from the prepared86.769h pool. All selected audio was already fully decoded.
Hi-Fi remains44.1kHz/MP3-upstream audio resampled for the48k clock,not native48k.
Square-root-duration speaker weighting gives Hi-Fi~17.46%of draws instead of
2.5%with uniform speaker choice;observed corpus draws are logged. Voice9017 is
entirely excluded. Noise peak range extends to-54dBFS for weak-click examples.

Full encoder/GRU gradients were nonzero in preflight. Physical6tracks with4-pass
accumulation retains24effective tracks/16current independent mixtures and uses
about1.97GB peak allocated in the maximum6s-pre-roll check.12x2was measured but
not chosen to leave GPU headroom. Pre-roll state views are compacted,discarded
history PCM is not synthesized;7context contracts preserve outputs and detached
history gradients. The first preflight and exact source versions are preserved.
This numerical optimization does not waive the old strict DSP1e-7 test.

Routine120cases remain reused development.24additional scenes from ONE withheld
Hi-Fi speaker/12utterances are frozen before fitting and evaluated only after
BOTH final candidates are fixed;the evaluator enforces both final markers and
checkpoint hashes. Existing heldout noise sources are reused,not new devices.
An additional30s neural-zero-state stress is pre-registered;DSP/guard and shipping
baseline stay nominal,so stress claims use raw fidelity and each candidate versus
itself. This is not whole-call certification.14sampling/context/phase/event/
holdout contracts passed. Full initialization,encoder/GRU updates and final RNG
equality are checked. No model export,app wiring,mic capture or deployment.

Post-long diagnosis,24October2026: the20000-update expanded run completed and
failed every full quality group. All31763speech files,363mouse files and978
keyboard files were exercised. More updates did not fix the observed failures.
`diagnose-erb-postlong.py` isolated a context-distribution error: training always
started recurrent/feature/conv state cold,while evaluation included long silence.
The same train-only clean clip's error-to-speech changes from-47.37dB with no
pre-roll to-6.25dB after6s silence. Torch-vs-JS spectrum relative RMS is~2.1e-7;
trained CPU whole/stream and CPU/GPU differences are~1e-6,not the large state
effect. The original strict DSP1e-7 test remains separate and is not waived.

The exact-zero-prefix reset counterfactual is diagnostic only,not a proposed
runtime VAD. It restores the three development groups from-5.76/-15.84/-17.00dB
event-error gains versus raw to only+0.09..+0.21dB. This does not demonstrate useful
under-speech click removal. `voice-erb-postlong-diagnosis-20261024/report.md`
retains the original failures and describes the undefined clean-vs-zero-error
metric in the first diagnostic file;actual clean error-to-speech is used instead.

The completed short experiment is `voice-erb-context-repair-20261024`: retain the
completed20000model,AdamW and RNG state;add2000updates at constant2e-5 on the SAME
29.67h local speech pool.20%cold/40%zero/20%quiet recorded noise/20%previous real
speech-noise batch warm-up spans0.05..6s. History is processed without gradients;
full STFT/overlap-add preserve the source clock,with loss on current4s. There is
no inference reset. Checkpoints20500/21000/22000are fixed before fitting. Ten
model/context contracts passed;trained GPU preflight checked finite gradients
for all histories and whole-vs-split PCM within declared numeric tolerance.
All120evaluation cases are reused development. At22000,the fresh-keyboard group
passes cleanWhole/clean100ms/quietMixture,but median event-error gain versus raw
is only0.031dB. Other groups still fail local speech/quiet-mixture checks,and no
group passes all gates. The86.77h prepared pool remains separate. See
`context-final-report.md` for all three correction checkpoints,including20500;
22000is a fixed control for the next test,not a claim it is the best checkpoint.

The active `voice-erb-phase-pilot-20261024` tests `erb_phase_context_model.py`:
six causal fine-bin phase/magnitude-change features feed a zero-initialized
residual head with146extra parameters. Only those146parameters train;all22000
base tensors are checked exactly unchanged at evaluation. The old optimizer is
not reused. Original function is exact in the CPU transfer contract;GPU trained
transfer differs at most1.19e-7PCM within declared numeric tolerance. Future
causality,streaming,zero-after-voice and gradient tests pass. Fixed1000updates
use the same data,losses and pre-roll,with250/500/1000evaluations. All120cases
remain reused development. The250check has no useful fresh-keyboard gain:
raw event error gain0.0306dB versus0.0312for the frozen base. No quality acceptance.
Paired per-scene deltas against the frozen base are saved separately from raw
and shipping-model comparisons. Native CPU p95about4.51ms excludes DSP/guard/
WASM/codec and does not establish a full real-time deadline. No app wiring.

Expanded public-corpus continuation,24October2026: `prepare-expanded-local-corpus.py`
hashed31763speech files from78VCTK speakers(29.666hours) and7927noise files.
The latter include363mouse files/353recording families(1.710hours),978keyboard
files/260families(2.703hours),and18.213hours of general noise.42exact duplicates
were removed. Existing validation speakers,closedp295/p300/p302,and conservative
mouse/DNS validation families are excluded. Recording families are not verified
physical devices. Private captures and noncommercial quarantine are excluded.

`erb_expanded_training.py` uses real4s sequence windows,joining short same-speaker
utterances with counted50-250ms gaps when needed. A physical12-track batch with
2-pass accumulation makes24effective tracks/16independent mixtures per optimizer
update.20000optimizer updates are fixed before fitting. Full optimizer/sampler/
Torch+CUDA RNG state is saved for continuation; a restart check differs by only
7.45e-9in parameters,and accumulated gradients differ by3.34e-6. This is numeric
equivalence,not guaranteed bit-exact GPU execution. Train-only profiling chose
float32 and12tracks(~2.90GB allocated);bfloat16 and24physical tracks were slower.

The isolated run is `voice-erb-expanded-local-20261024` on the AudioLab root.
Its `source/` directory freezes the trainer and Python evaluation sources.
`run-expanded-study.py` trains/evaluates fixed1000/4000/8000/12000/20000checkpoints.
The120frozen scenes contain96reused development cases plus24new-keyboard-source
cases. The complete114-file keyboard dataset(26.516s,CC-BY-4.0,verified publisher
MD5)is excluded from training. These become development after the first check;
they are not24devices or fresh-speaker acceptance. Actual JS synthesis/guard,
raw/current comparators,failures,and shared-gain audio are retained. No training
loss or running process is an accepted quality improvement.

`fetch-public-audio-expansion.py` downloads the official Hi-Fi TTS archive
(41,352,291,414bytes,CC-BY-4.0) under the E:training data root's
`public-expansion-20261024`. `prepare-hifitts-clean.py` verifies archive SHA256
and gzip CRC and extracts only publisher `clean` audio. The advertised291.6hours
include176.2hours of`other`;only115.4hours/3speakers are publisher-clean.
44.1kHz originals must not be described as native48kHz. Hi-Fi data is a separate
future training stage; the running local-corpus manifest never changes mid-run.
Consult live `study-status.json`,`training-progress.json`,and download/preparation
JSON files for completion; this paragraph records the protocol,not completion.

The verified Hi-Fi extraction completed:126439clean files/115.413hours.
`prepare-expanded-next-corpus.py` now prepares a separate106282-file speech
manifest:86.769hours/80speakers,including57.103Hi-Fi training hours from92/6097.
Hi-Fi9017 is entirely excluded;publisher dev/test also stay out. The combined
corpus lives in `voice-erb-expanded-hifi-prepared-20261024`; it has not trained.
44.1->48k polyphase conversion and four mixed batches passed train-only checks.
SciPy1.16.3 is isolated in E:optional-runtime;the running frozen trainer and its
environment were not updated. Hi-Fi upstream includes MP3,so FLAC/sample rate
does not establish native fullband or lossless source recording.

Content-quality revision: the initial expanded run stopped after1350logged steps
when a source failed its non-silence assertion. A full39690-file decode then found
two exactly silent DNS door clips; all other local training files were finite
and readable. Originals and the failed experiment are preserved. The current
run is `voice-erb-expanded-local-v2-20261024`: original row indices are retained,
the two hashes are disabled in sampling,and model/optimizer/sampler/Torch+CUDA
RNG are restored from the saved1000checkpoint. This explicit data revision is
a fork,not exact replay. Numeric restart/accumulation checks passed again.
The1000checkpoint remains rejected: fresh-keyboard median full-error gain versus
raw was-6.50dB,and speech-preservation gates failed. It is not an accepted model.
The corrected future pool is `voice-erb-expanded-hifi-prepared-v2-20261024`;
its full-content audit must be consulted alongside its prepared-only summary.

ERB-core/recipe continuation,24October2026: heavy layers now process64ERB bands
only;257-bin STFT is a signal bypass with a13->16->2pointwise correction head.
The1784212-parameter model trained8000fixed updates on all369public speech and
127noise files(34.46/29.14minutes),using SI-SDR/asymmetric-spectrum5 plus explicit
silence/level controls.24new mixtures were frozen before fitting and compared
separately from72continuity scenes. All sources were exercised;8000was mandatory.
Matched one-thread PyTorch preflight p95improved5.22->2.47ms versus the previous
heavy prototype;trained model p95about2.74ms,excluding DSP/WASM/call scheduling.
A single+0.530dB gain fitted on72training-only clean clips fixes clean-control
levels,not under-speech removal. Corrected new24 median event error gain versus
raw is only0.013dB and peak/tail/quiet-mixture checks still fail. Calibration
decision follows the first validation,so its repeat is development,not fresh
acceptance. See `voice-erb-core-recipe-20261024/report.md` on the AudioLab root.
Original plans/sampler revision/scorer versions are preserved;all app audio
sources and the shipping model remain unchanged. No mic or deployment occurred.

ERB/banded spectral CRN, 24 October 2026: a separate2093226-parameter model now
combines64ERB bands,full257-bin complex detail,causal2Dconvolutions,four recurrent
band lanes and a real/imaginary complex mask. A fixed1200-step from-scratch pilot
used the same48train/24known-development scenes. Both plain and current-guarded
outputs fail the quality/learnability gates; an unavailable-clean CRM oracle
passes. This short pilot does not establish that CRN architecture is inferior.
See `voice-erb-banded-crn-20261024/report.md` on the AudioLab root for all failures,
216actual-JS-DSP output WAVs and shared-gain examples. Eight model contracts and
trained streaming/causality/zero checks pass. A separate strict training-iSTFT
parity check fails unchanged1e-7 tolerance(max1.192e-7,RMS3.26e-9); it is retained,
not waived. Native one-thread PyTorch p95about5.85ms exceeds a5ms frame budget,
excluding DSP/guard; this is not a WASM or full-call speed comparison. No app,
capture,model promotion or production update occurred.

Learned-bank SlowFast architecture, 24 October 2026: implemented a1ms waveform
analysis/synthesis branch fused with internal pretrained SmartNet speech context
before a common temporal decoder.1600steps include400fast-only warmup and1200
joint steps; a fixed800step follow-up adds direct physical-noise latent targets
with a frozen learned bank. Both fail the declared quality/learnability gates.
The first model removes the same noise alone by about21dB on known development,
but its mixture gain versus raw remains near0; this must not be presented as
successful under-speech suppression. See the AudioLab root's
`voice-slowfast-learnedbank-20261024/report.md` and shared-gain listening files.
Eight contract tests and both trained-model checks pass. The initial150ms fast
history verification was rejected and corrected to280ms without changing the
2e-7 tolerance; seven dilated blocks require254ms history. This past context is
not extra future latency. Declared future support is191samples; browser/CPU
deadline and device behavior remain unverified. No application model changed.

Full history audit, 24 October 2026:173 artifact directories were indexed,
including repetitions and runtime checks, not173 independent experiments.
`voice-history-audit-20261024/report.md` on the AudioLab root maps19 evidence
entries. Full/encoder/decoder/mask training, presigmoid supervision, event hints,
AR, multiframe filters and reconstruction were already attempted. The subsequent
`voice-continuous-logit-20261024` study distinguishes continuous phase-sensitive
gain targets from the old zero-noise/teacher-foreground logit objective. Its
unavailable-clean-reference oracle helps, but two482-parameter ridge diagnostics
and one800-step decoder fit fail the3dB learnability gate. No model was promoted.
WASM caches preserve full source history; all outputs/models/reports remain onE:.

Mechanical overlap continued, 24 October 2026: the current baseline is now
`smartnet-v54-clicks-v1` (repair1600) plus its accepted pause protection, not the
historical v54-only baseline below. Shipped DFN3 alone failed the fixed68-scene
comparison. Two direct physical-noise pilots used the same48 training/24 known
development scenes including mouse and keyboard overlaps; neither passed noise
fit and clean-speech protection. No overlap fix was accepted or integrated.
See `E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10/voice-overlap-review-20261024/report.md`.
The DFN runner has three contract tests. Native0dB bypass skips1440 samples of
model delay: valid enabled processing uses the independently calibrated2336
samples including896 Worklet queue samples. The interrupted first DFN folder
is invalid; only `voice-overlap-deepfilter-v2-20261024` was scored. All new WAVs,
checkpoints and reports remain onE:; no private recording or capture was used.

Artifact storage, 23 October 2026: the user requested E: for all new research
outputs. Use `E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10/`
for models, audio, caches and reports. All 2561 files previously saved under
this chat's C: visualization directory were moved there with two SHA-256
checks before deleting the original copies. The old C: pathname is only a
junction for frozen manifests; new working scripts use E: directly. See
`artifact-migration-20261023/` in the new root. No new microphone capture is
authorized; use existing public data. Historical dated notes below retain
their original data-exposure boundaries and are not current holdout claims.

Quiet-click model trials, 21 October 2026: original-v54 fine-tuning now gives
large quiet-pause suppression on reused development scenes. The first encoder
trial and the stronger-preservation/context trial remain unaccepted: every
trained/blended variant fails at least one conservative speech check. Seven
variants, including an unchanged re-export control, were evaluated on8 scenes;
the control reproduces all8 waveforms exactly. Do not interpret increased
waveform error as the same dB loss in voice volume or as a perceptual score.
Training uses60 public speech files /12 speakers and72 noise recordings, with
no personal takes. Fresh p268/p269/p270 and four excluded mouse sources remain
unspent. Frozen sources, checkpoints, ONNX hashes, export/grid checks, complete
regressions and matched single-player A-to-B clips are recorded under
`output/voice-quiet-click-model-v3-20261021/report.md`. The pending listening
question refers to the separate first `quiet-encoder800` example. No model,
microphone capture, live-call processing, settings or publication changed.

Whole-pipeline audit and file-tool correction, 21 October 2026: the public model
hash is unchanged. Quiet-click level sensitivity, added comfort noise, raw fill
on missing results, removed stages and stale diagnostic paths are documented
in `output/voice-pipeline-audit-20261021/report.md`. These are separate findings;
they do not establish what happened on the friend's device.

`node client/scripts/smartnet-offline.mjs INPUT OUTPUT --profile production`
now reproduces the current neural stage, including its quiet guard, exact input
length and flushed/aligned file tail. It explicitly excludes the post-leveler,
comfort noise, capture AEC, scheduling and codec. `--profile model-only` keeps
historical behavior; an omitted profile warns and preserves that same behavior.
Two frozen outputs match exactly, a12347-sample final partial hop is retained,
and the recorded public normal-level model tap matches within2.04e-20.
The210 checks cover204 existing audio/transport tests and6 argument-contract
tests; these validate the tooling, not audible click improvement. See
`output/voice-pipeline-followup-20261021/report.md`. Live-call code is unchanged.

Mouse-click priority resumed, 21 October 2026: the isolated spectral burst
trial is rejected. Its speech-evidence variants were evaluated on40 reused
development and30 additional archived scenes /7 voices /8 mouse recordings.
Short100ms clean-speech checks expose regressions in6 of14 controls despite
acceptable whole-speech averages. Median overlapping-click improvement is0dB.
Some speech-free pauses improve; the matched demo is explicitly an improving
case, not a typical effect or accepted filter. No production change, personal
recording or new physical capture. The bounded-future prototype has no realtime
integration or measured call latency. See `output/voice-click-20261021/report.md`
and `listening/`. Original rejected v1 metadata understates future support by256
samples; the actual bound is1352, while the speech-safe wrapper declares1680.

Selected-delay experiment, 21 October 2026: the user hears clearer near speech
in one selected three-second browser example; the background voice is almost
unchanged. This is partial listening evidence, not echo-removal acceptance.
The direct delay guard regresses another quiet scene by10.19dB and is rejected
alone. Its uncertainty-selected wrapper has no speech-error regression over
0.2dB in21 fresh scenes, with6 exact no-echo controls; three noise-only windows
still exceed the RMS/peak regression screen across development and fresh data.
The implementation sharing an identical predictor matches all43 raw offline
scenes exactly. A new serial browser run has zero underrun/bypass/late samples
or failures; earlier overloaded captures remain reported. The listened clip
is sample exact after optimization. All85 tests and targeted type checks pass.
See `output/voice-residual-reference-20261021/report.md`, `summary.json` and
`listening-v1/user-feedback.json`. No production wiring or physical AEC proof.

Transition experiment, 21 October 2026: the60ms hold/low-band fork fails the
recorded soft-mouse noise control (+0.48 to+0.50dB RMS). The separate reciprocal
feature-normalization trial restores some100ms target projections but worsens
other speech/echo windows (up to3.49dB full error) and noise controls. The user
confirmed speech in both source contexts, then reported no noticeable speech
improvement in the processed A/B. Both approaches remain rejected; none is
integrated into the application. See `output/voice-transitions-20261021/report.md`.
The RNNoise probability probe detects speech including far echo; it is not a
near-speaker classifier and was not wired into any production or trial gate.

Listening review, 21 October 2026: the user reports that the v12 quiet-protection
A/B difference is not very audible. Treat the candidate as NOT accepted for a
meaningful audible improvement. The original four-second clip changes the
projected voice level by only0.94dB;2.36dB is the full-error improvement, not a
voice-level or perceptual-quality gain. The new diagnostic review at
`output/voice-quiet-audibility-20261021/review.json` screens100ms windows across46
saved public scenes. It does not identify lost words or measure intelligibility;
the public targets also contain breaths and recording noise. Selected windows
are now development data. Preserve the frozen v12 and all historical reports.

Earlier combined-graph evidence: `output/voice-chain-20261019/report.md` uses the
actual application SmartNet factory/Worker/Worklet and the frozen echo filter.
This is still a research prototype: quiet room overlap and one offline
post-disappearance window fail the predeclared checks. Production is unchanged.

## Current state, 18 October 2026

- `linear-return-echo.ts` is the frozen v3 baseline. It subtracts an estimate of the outgoing waveform and freezes adaptation at the first 10ms block of independent speech. This is waveform matching, not speaker recognition.
- `silence-safe-return-echo.ts` prevents an old predicted echo from playing on an exactly zero incoming block. Histories still advance. No quiet-speech threshold is used. This is a narrow fix, not general echo removal.
- `energy-bounded-return-echo.ts` is **rejected**. Total block energy is an unsuitable general limit during double-talk: correct echo subtraction can increase total energy when the signals previously interfered destructively. Mathematical property tests do not establish speech quality.
- The complex linear trial, upstream AEC3, hybrid and native Sonora profiles remain separate experiments. None is selected for production.
- V5 improves several numerical click metrics but some short peaks get worse. The user's representative A/B feedback was "Разницы почти нет"; V5 has not passed listening acceptance.
- `run-guard-ablation.mjs` shares model inference between unprotected and protected synthesis. Every protected WAV must reproduce the frozen baseline byte for byte. Removing quiet protection did not materially improve speech-overlapping click peaks in the additional 30 scenes. It is not a proposed production setting.
- `sender-return-echo.ts` is a separate sender-side fork. Residual growth freezes learning on a quiet second voice, while a wider initial learning limit permits colored paths to converge. It has promising new-voice browser results but also known offline regressions; it is not a universal replacement for v3.

The baseline uses 120 constructed echo scenes / 15 voices / 27 no-echo controls and 70 click scenes / 7 voices / 8 recorded mouse sources. Original SmartNet training exposure is unknown. Quiet speech is attenuated normal speech, not physical whisper. New safeguards reuse these scenes as development checks, not new holdouts.

## Reproduce in a fresh directory

Run from the repository root with Node 24+ and Python with NumPy/soundfile. Corpus preparation refuses to overwrite an existing corpus. Choose a new output root for each new corpus.

```powershell
$experiment = 'output/voice-robustness-repro-20261018-a'
$pythonAudio = 'E:/TarnVeil_GTCRN_Training/env/Scripts/python.exe'
& $pythonAudio client/scripts/voice-robustness/prepare.py --training-root E:/TarnVeil_GTCRN_Training/smartnet --output $experiment
node --experimental-transform-types --no-warnings client/scripts/voice-robustness/run-linear-echo.mjs "$experiment/echo" linear-reference-v3 selected
node --experimental-transform-types --no-warnings client/scripts/voice-robustness/run-linear-echo.mjs "$experiment/echo" linear-reference-silence-safe-v1 silence-safe
& $pythonAudio client/scripts/voice-robustness/score.py --output $experiment --kind echo --echo-mode linear-reference-v3
& $pythonAudio client/scripts/voice-robustness/score.py --output $experiment --kind echo --echo-mode linear-reference-silence-safe-v1
node --experimental-transform-types --no-warnings client/scripts/voice-robustness/run-click.mjs "$experiment/click" smartnet-v54-psa
node --experimental-transform-types --no-warnings client/scripts/voice-robustness/run-guard-ablation.mjs "$experiment/click" smartnet-v54-psa
& $pythonAudio client/scripts/voice-robustness/score-guard-ablation.py --corpus "$experiment/click"
```

Runs hash inputs, implementation and dependencies. Each completed WAV/checkpoint is written atomically. Resume rejects changed identities, missing outputs and altered WAVs. Changed source requires a fresh mode name. The interrupted historical `linear-reference` folder is invalid evidence. Fixed alignment is 0 samples for the linear variants, 304 for SmartNet synthesis and 431 for the old WASM AEC3 profile. These are not call latency claims.

## Real local browser RTP

`serve-browser-opus.mjs` serves one public WAV on loopback and accepts bounded captures. `browser-opus.mjs` creates two RTCPeerConnections, sends the reference through Opus, returns an attenuated/delayed copy through Opus again, and captures both signals in one AudioWorklet. No getUserMedia, account, external ICE server, audible speaker or physical microphone is used. Zero-volume HTML audio renderers activate Chromium's remote decoders. A connected session with silent captured audio is rejected.

```powershell
node client/scripts/voice-robustness/serve-browser-opus.mjs public-reference-48k.wav output/playwright/return-echo-new
# Open the printed loopback URL and press Run synthetic Opus round trip.
node --experimental-transform-types --no-warnings client/scripts/voice-robustness/score-browser-echo.mjs output/playwright/return-echo-new public-desired-48k.wav selected
node --experimental-transform-types --no-warnings client/scripts/voice-robustness/score-browser-echo.mjs output/playwright/return-echo-new public-desired-48k.wav silence-safe
& $pythonAudio client/scripts/voice-robustness/inspect-browser-timing.py --capture output/playwright/return-echo-new
```

This probe exposed weaker cancellation than fixed-delay/offline tests. Additional desired voice in its scoring runner is mixed AFTER the captured decoder, not sent through RTP. Offline timing diagnostics are never supplied to the working filter. This is not production SFU, external-network, FEC, physical AEC, long-call or device acceptance. The first historical capture `return-echo-20261018` was silent and invalid; validated data is in `return-echo-active-20261018`.

## Checks and reports

```powershell
node --experimental-transform-types --no-warnings --test client/scripts/voice-robustness/return-echo.test.mjs client/scripts/voice-robustness/linear-return-echo.test.mjs client/scripts/voice-robustness/checkpoint.test.mjs client/scripts/voice-robustness/energy-bounded-return-echo.test.mjs client/scripts/voice-robustness/silence-safe-return-echo.test.mjs
```

The additional sender bridge and quiet-speech learning tests are:

```powershell
node --experimental-transform-types --no-warnings --test client/scripts/voice-robustness/sender-aec-worklet.test.mjs client/scripts/voice-robustness/sender-return-echo.test.mjs
```

`output/voice-robustness-20261018/iteration2-report.md` covers the frozen baseline and earlier trials. `iteration3-report.md` adds user feedback, browser capture, guard ablation and safeguards. Corresponding report scripts audit these fixed experiment outputs, not arbitrary new corpora. Listening clips and feedback stay in `listening/`.

Before integration, actual reference/decoder timeline alignment, independent state per incoming track, reset/disposal, CPU/buffering and device/call behavior need validation. Android's direct native path is outside this prototype. Error metrics combine residual noise/echo and speech changes; they are not listening acceptance.

Historical optional `fetch-aec.mjs` pins `@ennuicastr/webrtcaec3.js@0.3.0`, verifies SHA-512, extracts an allowlist and runs no install scripts. Sonora source/build/cache and checksum/patch provenance stay in the explicit output folder.

Upstream: <https://github.com/ennuicastr/webrtcaec3.js> and <https://github.com/dignifiedquire/sonora>.

## Sender-side browser prototype (iteration 4)

`serve-sender-aec.mjs` serves a fixed, TypeScript-transpiled research graph and
records hashes of the actual source served. `sender-aec-browser.mjs` sends public
speech through RTP, takes the decoded render as the AEC reference, constructs a
digital echo/desired-voice mixture, processes it in an AudioWorklet, and sends
raw/processed/control tracks through return Opus. The seven capture taps include
synchronous pre-encoder data and independently decoded caller tracks. Only broad,
control-silent windows of the latter are compared by energy.

```powershell
node client/scripts/voice-robustness/serve-sender-aec.mjs reference-48k.wav desired-48k.wav output/playwright/sender-new .03 room sender-growth
# Open the printed loopback address and press Run sender AEC comparison.
& $pythonAudio client/scripts/voice-robustness/score-sender-aec.py --capture output/playwright/sender-new
```

The last arguments are desired scale (`1`, `.1`, `.03`), digital echo profile
(`direct`, `room`, `no-echo`, `disappears`) and engine (`selected`, `sender-growth`).
Use a fresh output directory. The source desired WAV should already have the
declared pause/speech schedule (the `prepare.py` echo target does).

The frame bridge has a tested fixed 480-sample delay across 128-sample browser
quanta. Failure switches to dry audio on the same delayed timeline; reset clears
the queued old source. This is a 10ms bridge delay, not call latency. No physical
microphone, audible speaker, native AEC/SmartNet combination, external network,
production client integration or listening acceptance is established.

`iteration4-report.md` and `iteration4-summary.json` include eight sender browser
captures, the predeclared additional-voice checks, 63 reused offline scenes and
all remaining regressions. The sender growth variant must not be wired into all
calls based on the favorable direct/room fixtures alone. Cold double-talk and
echo disappearance while desired speech continues remain open.

`fetch-localvqe.py` optionally fetches a pinned public LocalVQE v1.2 source/weight
allowlist for an independent comparison. It installs nothing. `run-localvqe.py`
uses existing CPU PyTorch with `weights_only=True`. Its low-band correction keeps
the original high frequencies. The generic DCT decoder's overlap count attenuates
this checkpoint's STFT identity path by 6.02dB; `localvqe_synthesis.py` derives its
normalization from the fixed transform pair. `check-localvqe-transform.py` checks
identity tones and zero input before quality claims. The first v1 output has the
normalization error and is invalid quality evidence. Corrected v2 still loses
some very quiet overlapping speech and is not selected. This research adapter
has not established native/GGML equivalence or streaming latency.

LocalVQE source: <https://github.com/localai-org/LocalVQE> (Apache-2.0). Checkpoint
and source digests, publisher revisions and license are stored with the download.

## Causal path tracking and disappearance (iteration 5)

`paired-return-echo.ts` compares the frozen accepted sender-v2 shadow with
`stable-return-echo.ts`. Delay changes require corroboration for precise paths;
learning uses a calibrated residual floor. `return-presence.ts` and
`spectral-return-presence.ts` release obsolete subtraction when the reference
no longer supports it. The clean target is never passed into these engines.
`serve-paired-aec.mjs` and `paired-aec-worklet.mjs` leave the iteration4 sources
intact and preserve the tested fixed480sample buffering and dry failure path.

```powershell
node --experimental-transform-types --no-warnings --test client/scripts/voice-robustness/*.test.mjs
node --experimental-transform-types --no-warnings client/scripts/voice-robustness/run-linear-echo.mjs CORPUS/echo linear-reference-paired-v5 paired
& $pythonAudio client/scripts/voice-robustness/score.py --output CORPUS --kind echo --echo-mode linear-reference-paired-v5
node client/scripts/voice-robustness/serve-paired-aec.mjs reference48k.wav desired48k.wav output/playwright/FRESH .03 room paired
& $pythonAudio client/scripts/voice-robustness/report-iteration5.py
```

The fixed experiment report audits 144 offline scenes (120 reused,24 new), eight
recorded browser replays and four new real local RTP captures, plus36 tests.
All30 no-echo controls are bit exact. All five previous material regressions
are resolved at the predeclared0.2dB threshold, but one new coded scene regresses
by0.209dB. Direct/room quiet speech and no-echo browser checks pass. The new
disappearance capture **fails** its predeclared20dB improvement criterion:
the detector eventually releases the obsolete echo, but too late to avoid the
initial phantom burst. This new capture is now development evidence.

`iteration5-selection.json` freezes sources/criteria before new voices. See
`iteration5-report.md` and `iteration5-summary.json` for residual errors, timing,
RTP concealment counters and all artifact hashes. Do not interpret good
projected voice gain, digital numerical-floor suppression or unit tests as
physical-call/listening acceptance. No production graph/model was changed;
clicks remain unresolved. Next work targets faster disappearance detection
without mistaking partial echo or foreground speech for absence.

Checkpoint writes now sync the temporary file before rename. Truncated/NUL
metadata is rejected. Interrupted pre-fsync trials are preserved but excluded
from the final complete, hashed runs.

## Faster release with matched listening examples (iteration 6)

`fast-return-echo.ts` and `fast-spectral-return-presence.ts` preserve the frozen
v5 files. A decisive signed observation across at least24 spectral peaks can
release stale subtraction without waiting for two successive observations.
The interpolation coefficient is0.65 per10ms block. Coherent partial return,
different overlapping voices, dry/reset and the existing bridge tests run in
the43-test suite. No clean target is passed to inference.

```powershell
node --experimental-transform-types --no-warnings client/scripts/voice-robustness/run-fast-echo.mjs CORPUS/echo linear-reference-fast-v6 fast
node client/scripts/voice-robustness/serve-fast-aec.mjs reference48k.wav desired48k.wav output/playwright/FRESH .03 room fast
node --experimental-transform-types --no-warnings client/scripts/voice-robustness/replay-fast-sender.mjs CAPTURE_MANIFEST.json FRESH_REPLAY_OUTPUT
& $pythonAudio client/scripts/voice-robustness/make-iteration6-examples.py
& $pythonAudio client/scripts/voice-robustness/report-iteration6.py
```

`iteration6-selection.json` freezes sources and criteria before preparing
p252/p253/p254. The report audits168 offline scenes,33 no-echo controls,
12 reused and4 fresh browser captures. Compare full error against frozen-v5;
the known0.209dB coded regression against original-v3 is still separate.

`listening/iteration6/examples.md` provides matched A(previous-v5), B(fast-v6)
and clean-target WAVs: the same4s source/time, one fixed gain per set, identical
10ms edge fades and PCM16 export. The clips include the initial transition;
they are causal replays of the identical recorded local-browser sender PCM,
not independently clocked decoder tracks. Public voices and synthetic echoes
do not establish physical-call behavior or listening acceptance. Initial
causal detection transients remain. Nothing is wired into production.

For exact comparison with live Worklet output, `phase-aec-browser.mjs` records
the capture's first global frame and `phase-aec-worklet.mjs` its first process
frame. `replay-phase-sender.mjs` preserves the full declared silent prefix
`captureStartFrame - firstProcessFrame - 480`, including periodic evidence and
spectral counters; preserving only the modulo480 phase is insufficient.
All15 quantum phases and counter-dependent processing are tested. The final
suite has43 tests. DSP sources/thresholds stay frozen throughout this telemetry
repair. Four repeated instrumented captures reuse the fresh voices and are
runtime repeat evidence, not another voice holdout. The first timing-message
revision failed before saving audio and is excluded as `rejected-v1`.

The first new room capture fails the frozen10dB suppression requirement and is
reported even if other scenes pass. Its identical old/new PCM replays show it
is an existing echo-predictor limitation, not a new faster-release regression.
Initial phase-unknown capture replays are not claimed bit exact to live output.

## Actual SmartNet cascade and fake native capture (19 October)

`serve-chain-probe.mjs` serves the unmodified client modules through its Vite
configuration. `chain-browser.mjs` drives two actual `createSmartNetNode` graphs
from the same decoded-render synthetic microphone: current SmartNet versus
FastAEC followed by SmartNet. Nine synchronous/returned taps record both paths.
The model is v54-psa SHA37009b..., quiet guard protect12-bounded-v1. Worker
failure/bypass/underrun counters are part of acceptance, not hidden by offline
inference. `score-chain-browser.py` uses declared constant playout delays only.

```powershell
node client/scripts/voice-robustness/serve-chain-probe.mjs CASE.json FRESH_OUTPUT
# Open /__voice-probe/ at the printed origin and run the comparison.
& $pythonAudio client/scripts/voice-robustness/score-chain-browser.py --capture FRESH_OUTPUT
node --experimental-transform-types --no-warnings client/scripts/voice-robustness/run-chain-offline.mjs CORPUS OUTPUT
& $pythonAudio client/scripts/voice-robustness/score-chain-offline.py
& $pythonAudio client/scripts/voice-robustness/make-chain-examples.py
& $pythonAudio client/scripts/voice-robustness/report-chain-stage.py
```

The fixed stage has18 new local scenes /3 voices, including6 quiet copies.
Six no-echo controls reproduce both model branches byte for byte. One speech
window regresses0.352dB; a live quiet room window loses1.787dB voice projection
after SmartNet, versus0.029dB after the echo filter alone. These are failures,
not a production recommendation. Four fresh RTP captures plus a development
pilot had no SmartNet underrunSamples/bypassSamples/runtime failures on this host.

Two compatibility checks use getUserMedia with verified Chromium fake-device
and public WAV flags. Settings confirm capture AEC requested, browser NS/AGC
off, and actual SmartNet active. `native-chain-smoke.html` additionally tests
capture ->FastAEC ->SmartNet on a voice-only fake microphone and an unrelated
digital reference. Never run the fake checks on a normal device: scripts reject
non-fake device labels and the automation verifies the launch command first.
There is no matching non-muted native render/acoustic path, so native echo
cancellation effectiveness, hardware/headphones/Bluetooth/external calls remain
unverified. The main RTP mixture bypasses native capture AEC.

`output/voice-chain-20261019/listening/examples.md` contains actual pre-encoder
browser A/B/clean-target WAVs for all four cases, including failed room. Same
segment, one gain per triple, fixed declared alignment, identical fades/PCM16.
45 research tests and142 targeted application tests passed. No app defaults,
personal speaker profiles, mouse templates, models or releases were changed.
