# Transient repair Stage 0/1 + Stage 2 pilot

Offline comparison of the production SmartNet v54 stage against event-aware
transient repair. All data is existing public speech/noise plus measured
mouse/keyboard transients; no personal capture, no product wiring.

## Stage 0/1

`make_corpus.py` builds 84 eight-second scenes: breath, mouse, keyboard, fan and
a synthetic street proxy at 0/10 dB SNR, plus sparse click scenes with exact
event hints. `smartnet-offline.mjs` produces the v54 output and `apply-v2.mjs`
runs `ClickSuppressorV2` after or before it. `score.py` writes the report.

Result: V2 is a no-go. It reduces SI-SDR by 0.16–0.48 dB, is negative on the
sparse click metric and also changes clean speech. See
`output/transient-repair-20261106/report.md`.

## Stage 2 pilot

`stage2_make_data.py` builds 100 train / 24 validation four-second clean-speech
scenes with real mouse/keyboard click stems, random levels and binary event
hints. It also includes clean controls and hint-only false events. Held-out
readers and click stems are used for validation.

`train_refiner.py` trains a small fully convolutional U-Net:

- input: raw mixture (or v54 output) + event-hint channel;
- output: residual repair, gated by the event hint;
- target: clean speech;
- loss: click-weighted L1 + multi-resolution STFT + identity penalty outside
  clicks.

```powershell
$py = 'E:\TarnVeil_GTCRN_Training\env\Scripts\python.exe'
& $py client/scripts/transient-repair/stage2_make_data.py
# generate `<scene>-model.wav` with scripts/smartnet-offline.mjs
$env:SOURCE='input'; $env:EPOCHS='30'; $env:STEPS='200'
& $py client/scripts/transient-repair/train_refiner.py
& $py client/scripts/transient-repair/apply_refiner.py
# generate `<scene>-refined-model.wav` with scripts/smartnet-offline.mjs
& $py client/scripts/transient-repair/stage2_score.py
```

### Result

- Pre-model refiner: +3.5 dB click gain and +1.7 dB SI-SDR **before v54**, but
  end-to-end after v54 it loses 0.20 dB SI-SDR and 0.21 dB on the click metric.
  Hint-only false events cost 0.23 dB.
- Post-model refiner: converges to identity and learns no useful click repair.
- Clean controls stay identity when the hint is zero.

The wrapper/refiner approach does not pass. The next variable must be inside the
main model or its training target (joint click-aware training / target speaker),
not another post-filter around the accepted checkpoint. Nothing in this pilot is
wired into production.
