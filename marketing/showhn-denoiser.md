# Show HN submission — TarnVeil Denoise

> Draft. Pass it through your own voice before posting (HN sniffs out generated text).
> All numbers are from the reproducible benchmark, not memory.

## URL to submit

```
https://github.com/Amesu-afk/tarnveil-denoise
```

(The repo, not a domain — the README leads with the story, the benchmark, and links
the demo. Submit the repo; put the "hear it" link in the first comment.)

## Title (pick one)

1. **Show HN: A from-scratch browser noise suppressor for keyboard clicks over speech**
   *(recommended — honest, concrete, no comparison-bait that invites "well, actually")*
2. Show HN: My noise suppressor vs DeepFilterNet3 on keyboard clicks (reproducible bench)
   *(stronger hook, higher risk — the comparison in the title draws scrutiny; only if the
   benchmark is bulletproof, which it is)*
3. Show HN: I trained a noise suppressor and measured where spectral masking caps out

## First comment (post this yourself, immediately)

I built this for the voice rooms in a small chat app of mine, then pulled it out as a
standalone package. It's a Web Audio node backed by a streaming 48 kHz model, trained
from scratch — it runs entirely in the browser, nothing leaves the machine.

The case I actually cared about is a keyboard click landing **on top of speech**. Most
denoisers (RNNoise, DeepFilterNet, Krisp) handle steady noise and even clicks in silence
well, but a click over the voice slips through — its energy sits at 2–8 kHz, right where
/s/ and /t/ live, and a spectral mask can't cut that band without eating the consonant.

A few things I learned the hard way that might be useful:

- **The obvious metric lies.** Peak-of-frame measures the *voice* (it's louder than the
  click) and hands every denoiser a flattering ~0 dB. You have to score the residual:
  enhance(speech), enhance(speech+click), subtract.
- **I measured the ceiling.** An oracle mask that's *given* the clean click and speech
  only reaches ~10 dB over speech. So asking a model for 12–15 dB is asking it to beat
  the ground truth; above that you're into phase, not masking.
- **More data didn't help** — unseen keyboards leak the same as trained ones (7.4 vs 7.5
  dB). The ceiling is the band, not coverage.

There's a reproducible benchmark in the repo (`npm run bench`) that scores the model
against the DeepFilterNet3 wasm on frozen fixtures. On the keyboard clip the model
suppresses the click over speech by 10.4 dB while DeepFilterNet3 leaves it ~3 dB *louder*,
and it does that leaving the voice essentially untouched where DFN3 rewrites it. Honest
caveat: **in a silent pause DeepFilterNet3 is more consistent** (tighter worst-case) — it's
a general denoiser and wins there; the model only wins the specific over-speech case it was
built for.

Limitations, up front: over-speech is still the weakest case, weights are 33 MB, it's
48 kHz only, untested on phones, and there's no npm package yet (copy `src/`). Apache-2.0,
weights in the releases.

Happy to answer anything about the DSP or the training. And if you've got a recording
where keyboard noise actually ruins your calls, send it — that's the case I want to break.
