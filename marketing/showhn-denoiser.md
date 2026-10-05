# Show HN draft

Status: draft for the maintainer to post. Package 0.4.0 is published on npm; verify the live demo and repository before submission.

Title: Show HN: A browser noise suppressor with a keyboard-over-speech benchmark

URL: https://github.com/Amesu-afk/tarnveil-denoise

First comment:

I built this for voice rooms in TarnVeil, then extracted the inference code and weights so other browser apps can try it. It is a 48 kHz Web Audio node; a Worker runs the model locally.

The awkward case is a key click overlapping speech. There is an aligned before/after/reference player here: https://tarnveil.ru/en/remove-keyboard-noise.html. The input mixes separately recorded speech and keyboard clicks; it is not a live call. The page states the model, processing path and limitations.

The repo includes a local recorder, a compiled npm package (`npm install tarnveil-denoise`) and a fixed-fixture benchmark against DeepFilterNet3. On that keyboard mixture, v54's median over-speech residual suppression is 10.4 dB, but the tenth percentile is 0 dB. Some clicks remain. Those results describe that fixture, not a general ranking of denoisers.

Weights are 32.6 MiB, processing requires 48 kHz, and speech can change. The model/DSP delay is 11.33 ms, plus browser buffering. Code and weights are Apache-2.0; training code is not published. npm: https://www.npmjs.com/package/tarnveil-denoise.

I'd especially appreciate reports from Firefox/Safari or microphones unlike mine: does the recorder start, keep up, and preserve speech acceptably? The issue template lists the environment and pipeline details needed to reproduce a result.
