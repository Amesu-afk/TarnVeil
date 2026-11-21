"""Check identity initialization, causal state, finite silence and gradients."""
import argparse
import json
from pathlib import Path
import sys
import numpy as np
import torch

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root', required=True)
parser.add_argument('--checkpoint', required=True)
parser.add_argument('--cache', required=True)
parser.add_argument('--output', required=True)
parser.add_argument('--complex-strength', type=float, default=0.)
parser.add_argument('--filter-taps', type=int, default=1)
parser.add_argument('--bound-to-output', action='store_true')
parser.add_argument('--nonamplifying', action='store_true')
parser.add_argument('--history-frames', type=int, default=2)
parser.add_argument('--band-context', action='store_true')
args = parser.parse_args()
sys.path.insert(0, str(Path(args.project_root).resolve()))
from smartnet.model import SmartNetConfig
from quiet_input_model import create_conditioned_model, apply_feature_config

torch.set_num_threads(2)
torch.manual_seed(20261018)
checkpoint = torch.load(args.checkpoint, map_location='cpu', weights_only=True)
config = SmartNetConfig(**checkpoint['model_config'])
base = apply_feature_config(create_conditioned_model(config, checkpoint), checkpoint).eval()
base.load_state_dict(checkpoint['model'])
model = apply_feature_config(create_conditioned_model(config, {**checkpoint,
    'transient_refiner': {'channels': 16, 'max_cut': .6, 'complex_strength': args.complex_strength,
                          'filter_taps': args.filter_taps, 'bound_to_output': args.bound_to_output,
                          'nonamplifying': args.nonamplifying, 'history_frames': args.history_frames,
                          'band_context': args.band_context}}), checkpoint).eval()
loaded = model.load_state_dict(checkpoint['model'], strict=False)
if loaded.unexpected_keys or any(not k.startswith('refiner.') for k in loaded.missing_keys):
    raise RuntimeError('Refiner initialization mismatch')
cache = Path(args.cache)
scene = json.loads((cache / 'frames.json').read_text())['cases'][0]
cache = Path(scene.get('cacheDir', cache))
x = torch.from_numpy(np.fromfile(cache / (scene['id'] + '-long.f32'), 'float32').reshape(1, -1, 513, 2)[:, :64])
fine = torch.from_numpy(np.fromfile(cache / (scene['id'] + '-fine.f32'), 'float32').reshape(1, -1, 2, 257, 2)[:, :64])
with torch.no_grad():
    h, p = base.initial_state(1)
    old = base(x, h, p, fine_spectrum=fine)[0]
    h, p = model.initial_state(1)
    neutral = model(x, h, p, fine_spectrum=fine)[0]
identity = float((old - neutral).abs().max())
if identity > 1e-7:
    raise RuntimeError('Refiner is not neutral at initialization')
for name, parameter in model.named_parameters():
    parameter.requires_grad_(name.startswith('refiner.'))
h, p = model.initial_state(1)
output = model(x, h, p, fine_spectrum=fine)[0]
output.square().mean().backward()
gradient = model.refiner[-1].weight.grad
if gradient is None or not torch.isfinite(gradient).all() or not gradient.abs().sum() > 0:
    raise RuntimeError('Neutral refiner has no finite learning gradient')
with torch.no_grad():
    model.refiner[-1].bias.fill_(.1)
    model.refiner[-1].bias[0] = -1.
    h, p = model.initial_state(1)
    chunk, chunk_state, chunk_magnitude, _ = model(x, h, p, fine_spectrum=fine)
    h, p = model.initial_state(1)
    streamed = []
    for at in range(64):
        y, h, p, _ = model(x[:, at:at+1], h, p, fine_spectrum=fine[:, at:at+1])
        streamed.append(y)
    stream = torch.cat(streamed, 1)
    error = float((chunk - stream).abs().max())
    state_error = float((chunk_state - h).abs().max())
    if error > 2e-5 or state_error > 2e-5:
        raise RuntimeError('Refiner chunk/stream state diverges')
    changed_x, changed_fine = x.clone(), fine.clone()
    changed_x[:, 48:] *= -1
    changed_fine[:, 48:] *= -1
    h, p = model.initial_state(1)
    future = model(changed_x, h, p, fine_spectrum=changed_fine)[0]
    if not torch.equal(chunk[:, :96], future[:, :96]):
        raise RuntimeError('Future frames affect prior outputs')
    h, p = model.initial_state(1)
    silent = model(torch.zeros_like(x), h, p, fine_spectrum=torch.zeros_like(fine))
    if not all(torch.isfinite(t).all() for t in silent) or silent[0].abs().max() != 0:
        raise RuntimeError('Silent refiner output invalid')
    if not torch.equal(chunk[:, :2], fine[:, :1].reshape(1, 2, 257, 2)):
        raise RuntimeError('Cold refiner output must preserve raw first hop')
    if args.nonamplifying:
        power_excess = float((chunk.square().sum(-1) - old.square().sum(-1)).clamp_min(0).max())
        if power_excess > 1e-6:
            raise RuntimeError('Nonamplifying refiner raises base spectral power')
    if args.bound_to_output:
        silence_after_sound = model(torch.zeros_like(x[:, :1]), chunk_state,
                                    chunk_magnitude, fine_spectrum=torch.zeros_like(fine[:, :1]))[0]
        if silence_after_sound.abs().max() != 0:
            raise RuntimeError('Bounded correction emits historical sound into exact silence')
result = {'passed': True, 'neutralMaxError': identity, 'gradientFinite': True,
          'chunkStreamMaxError': error, 'stateMaxError': state_error,
          'causalFutureCheck': True, 'silenceFinite': True,
          'hiddenWidth': int(h.shape[-1]), 'refinerParameters': sum(p.numel() for p in model.refiner.parameters()),
          'extraLookaheadSamples': 0, 'complexStrength': args.complex_strength, 'filterTaps': args.filter_taps,
          'boundToOutput': args.bound_to_output, 'silenceAfterSoundChecked': args.bound_to_output,
          'historyFineFrames': args.history_frames, 'nonamplifying': args.nonamplifying,
          'wholeSpectrumBandContext': args.band_context,
          'nonamplifyingMaxPowerExcess': power_excess if args.nonamplifying else None}
Path(args.output).write_text(json.dumps(result, indent=2), encoding='utf8')
print(json.dumps(result))
