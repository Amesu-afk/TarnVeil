"""Verify differentiable synthesis against cached production FFT and raw audio."""
import argparse
import json
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
from wave_tail_loss import FineSynthesis, wave_tail_loss

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--cache', required=True)
parser.add_argument('--output', required=True)
args = parser.parse_args()
torch.set_num_threads(2)
cache = Path(args.cache)
manifest = json.loads((cache / 'frames.json').read_text('utf8'))
scene = manifest['cases'][0]
fine = np.fromfile(cache / f"{scene['id']}-fine.f32", 'float32').reshape(1, -1, 257, 2)
case_path = Path(manifest['casesPath'])
source = Path(scene['input'])
if not source.is_absolute():
    source = case_path.parent / source
audio, rate = sf.read(source, dtype='float32')
if rate != 48000:
    raise ValueError('Expected 48 kHz')
synth = FineSynthesis()
reference = torch.from_numpy(fine)
decoded = synth(reference).numpy()[0]
maximum = float(np.max(abs(decoded[512:len(audio)] - audio[512 - 304:len(audio) - 304])))
if maximum > 3e-6:
    raise RuntimeError(f'Production FFT/wave synthesis mismatch: {maximum}')
torch.manual_seed(20261007)
enhanced = (reference * .95).clone().requires_grad_(True)
loss, metrics = wave_tail_loss(synth, enhanced, reference, reference, reference, reference, torch.ones(1))
loss.backward()
if not torch.isfinite(loss) or not torch.isfinite(enhanced.grad).all() or not enhanced.grad.abs().sum() > 0:
    raise RuntimeError('Wave objective has invalid or missing gradients')
exact, _ = wave_tail_loss(synth, reference, reference, reference, reference, reference, torch.ones(1))
if float(exact) > 1e-8:
    raise RuntimeError('Identity reconstruction is penalized')
noise = torch.randn_like(reference) * reference.square().mean().sqrt() * .2
mixture = reference + noise
teacher = mixture * .65
candidate = (mixture * .95).clone().requires_grad_(True)
base, _ = wave_tail_loss(synth, candidate, reference, mixture, teacher, teacher, torch.ones(1))
component, detail = wave_tail_loss(synth, candidate, reference, mixture, teacher, teacher, torch.ones(1), component_weight=4.)
component.backward()
if (not torch.isfinite(component) or not torch.isfinite(candidate.grad).all()
        or not candidate.grad.abs().sum() > 0 or not component > base
        or not detail['componentRegression'] > 0):
    raise RuntimeError('Separate voice/noise constraint is inactive or has invalid gradients')
same, same_detail = wave_tail_loss(synth, teacher, reference, mixture, teacher, teacher, torch.ones(1), component_weight=4.)
if float(same_detail['componentRegression']) > 1e-8:
    raise RuntimeError('Component preservation penalizes an unchanged teacher')
result = {'passed': True, 'productionIdentityMaxError': maximum,
          'gradientFinite': True, 'identityLoss': float(exact), 'attenuatedVoiceLoss': float(loss.detach()),
          'componentGradientFinite': True, 'componentLoss': float(detail['componentRegression']),
          'unchangedTeacherComponentLoss': float(same_detail['componentRegression'])}
Path(args.output).write_text(json.dumps(result, indent=2), encoding='utf8')
print(json.dumps(result))
