# v0.2.0 — model v33

The weights the `src/` in this repository expects. Without this file the node has
nothing to run, so `createDenoiseNode` returns `null` — see the README for wiring.

The model changes from `smartnet-v7-hardmine` to `smartnet-v33-rooms`. The graph
signature is unchanged (`spectrum`, `hidden`, `previous_log_magnitude`), and so are the
file size and the per-frame cost, so this is a file swap with no code change.

## What moved

Between v7 and v33 sits a data campaign: a mouse-transient pack of 276 groups and 82
minutes, 10 308 CC0 noise files, 1 304 measured room responses in place of 72, and a set
of mechanical noises. Measured on one recording through the full production chain:

| | v7-hardmine | v33-rooms |
| --- | --- | --- |
| click in a pause between words | 36.5 dB | **45.0 dB** |
| click on top of speech | 7.0 dB | 7.2 dB |

The gain is entirely in the click-in-silence case, and it is large. On top of speech
there is no difference, and that is not a shortcoming of this build: suppression of a
click that lands on the voice runs into about 7 dB for any model of this class. That
ceiling was probed sixteen ways — training data, model size, objective, analysis
resolution, and several alternative mechanisms — and none of them moved it.

## Files

| file | size | sha256 |
| --- | --- | --- |
| `smartnet-v33-rooms.onnx` | 34 175 112 B (33 MB) | `6d77c5b7818e5cd63010c765a51298163b281aaa18ffa560278d885467d1f2a7` |

`SHA256SUMS.txt` carries the same digest in `sha256sum -c` format.
