"""Check neutral sample correction, finite learning, exact FFT layout and causality."""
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
parser.add_argument('--input-scale', type=float, default=1.)
parser.add_argument('--history-frames', type=int, default=0)
parser.add_argument('--channels', type=int, default=16)
parser.add_argument('--localized-gate', action='store_true')
args = parser.parse_args()
sys.path.insert(0, str(Path(args.project_root).resolve()))
from smartnet.model import SmartNetConfig
from quiet_input_model import create_conditioned_model, apply_feature_config
from wave_tail_loss import FineSynthesis
from transient_wave_loss import transient_wave_loss

torch.set_num_threads(2)
torch.manual_seed(20261020)
checkpoint = torch.load(args.checkpoint, map_location='cpu', weights_only=True)
config = SmartNetConfig(**checkpoint['model_config'])
base = apply_feature_config(create_conditioned_model(config, checkpoint), checkpoint).eval()
base.load_state_dict(checkpoint['model'])
model = apply_feature_config(create_conditioned_model(config, {**checkpoint,
    'time_refiner': {'channels': args.channels, 'max_strength': 1.5, 'input_scale': args.input_scale,
                     'history_frames': args.history_frames, 'localized_gate': args.localized_gate}}), checkpoint).eval()
loaded = model.load_state_dict(checkpoint['model'], strict=False)
buffers = {'ifft_basis', 'fft_basis', 'correction_support'}
if loaded.unexpected_keys or any(not k.startswith('refiner.') and k not in buffers for k in loaded.missing_keys):
    raise RuntimeError('Refiner initialization mismatch')
cache = Path(args.cache)
scene = json.loads((cache / 'frames.json').read_text())['cases'][0]
cache = Path(scene.get('cacheDir', cache))
x = torch.from_numpy(np.fromfile(cache / (scene['id'] + '-long.f32'), 'float32').reshape(1, -1, 513, 2)[:, :64])
fine = torch.from_numpy(np.fromfile(cache / (scene['id'] + '-fine.f32'), 'float32').reshape(1, -1, 2, 257, 2)[:, :64])
raw = fine.reshape(1, 128, 257, 2)
ifft = torch.nn.functional.linear(raw.flatten(-2), model.ifft_basis)
fft = torch.nn.functional.linear(ifft, model.fft_basis).reshape_as(raw)
native = torch.fft.irfft(torch.view_as_complex(raw.contiguous()), n=512)
fft_error = float((ifft - native).abs().max())
# Self-conjugate frequencies have zero imaginary parts in real STFTs.
round_trip = float((fft - raw).abs().max())
if fft_error > 2e-6 or round_trip > 2e-5:
    raise RuntimeError(f'Fixed FFT layout differs: {fft_error}, {round_trip}')
with torch.no_grad():
    h, p = base.initial_state(1)
    old = base(x, h, p, fine_spectrum=fine)[0]
    h, p = model.initial_state(1)
    neutral = model(x, h, p, fine_spectrum=fine)[0]
identity = float((old - neutral).abs().max())
if identity != 0:
    raise RuntimeError('Time refiner is not neutral at initialization')
for name, parameter in model.named_parameters():
    parameter.requires_grad_(name.startswith('refiner.'))
h, p = model.initial_state(1)
output = model(x, h, p, fine_spectrum=fine)[0]
output.square().mean().backward()
gradient = model.refiner[-1].weight.grad
if gradient is None or not torch.isfinite(gradient).all() or not gradient.abs().sum() > 0:
    raise RuntimeError('Time refiner has no finite learning gradient')
with torch.no_grad():
    model.refiner[-1].bias.fill_(.5)
    h, p = model.initial_state(1)
    chunk, chunk_state, _, _ = model(x, h, p, fine_spectrum=fine)
    h, p = model.initial_state(1)
    streamed = []
    for at in range(64):
        y, h, p, _ = model(x[:, at:at+1], h, p, fine_spectrum=fine[:, at:at+1])
        streamed.append(y)
    stream = torch.cat(streamed, 1)
    error = float((chunk - stream).abs().max())
    state_error = float((chunk_state - h).abs().max())
    if error > 2e-5 or state_error > 2e-5:
        raise RuntimeError('Time refiner chunk/stream state diverges')
    changed_x, changed_fine = x.clone(), fine.clone()
    changed_x[:, 48:] *= -1
    changed_fine[:, 48:] *= -1
    h, p = model.initial_state(1)
    future = model(changed_x, h, p, fine_spectrum=changed_fine)[0]
    if not torch.equal(chunk[:, :96], future[:, :96]):
        raise RuntimeError('Future frames affect prior time-refiner outputs')
    h, p = model.initial_state(1)
    silent = model(torch.zeros_like(x), h, p, fine_spectrum=torch.zeros_like(fine))
    if not all(torch.isfinite(t).all() for t in silent) or silent[0].abs().max() > 1e-7:
        raise RuntimeError('Silent time refiner output invalid')
    if not torch.equal(chunk[:, :2], fine[:, :1].reshape(1, 2, 257, 2)):
        raise RuntimeError('Cold time-refiner output must preserve raw first hop')
synth = FineSynthesis()
reference = raw.clone()
noise = torch.randn_like(raw) * raw.square().mean().sqrt() * .2
mixture = reference + noise
teacher = mixture * .8
improved = reference.clone().requires_grad_(True)
exact, _ = transient_wave_loss(synth, improved, reference, mixture, teacher, teacher, torch.ones(1))
if float(exact.detach()) != 0:
    raise RuntimeError('Actual clean target is penalized by transient objective')
worse = mixture.clone().requires_grad_(True)
loss, _ = transient_wave_loss(synth, worse, reference, mixture, teacher, teacher, torch.ones(1))
loss.backward()
if not torch.isfinite(loss) or not torch.isfinite(worse.grad).all() or not worse.grad.abs().sum() > 0:
    raise RuntimeError('Transient objective has invalid gradients')
silence, _ = transient_wave_loss(synth, raw*0, raw*0, raw*0, raw*0, raw*0, torch.ones(1))
if float(silence) != 0:
    raise RuntimeError('Silent transient objective invalid')
result = {'passed': True, 'neutralMaxError': identity, 'gradientFinite': True,
          'fixedIFFTMaxError': fft_error, 'fixedFFTRoundTripMaxError': round_trip,
          'chunkStreamMaxError': error, 'stateMaxError': state_error,
          'causalFutureCheck': True, 'silenceFinite': True,
          'cleanTransientLoss': float(exact.detach()), 'silentTransientLoss': float(silence),
          'transientGradientFinite': True,
          'hiddenWidth': int(h.shape[-1]), 'refinerParameters': sum(p.numel() for p in model.refiner.parameters()),
          'extraLookaheadSamples': 0, 'inputScale': args.input_scale, 'historyFrames': args.history_frames,
          'localizedGate': args.localized_gate}
Path(args.output).write_text(json.dumps(result, indent=2), encoding='utf8')
print(json.dumps(result))
