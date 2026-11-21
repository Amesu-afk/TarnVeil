"""Verify the guard protects clicks without charging unchanged/clean output."""
import argparse
import json
from pathlib import Path
import torch
from bin_guard_loss import bin_guard_loss

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', required=True)
args = parser.parse_args()
torch.set_num_threads(2)
torch.manual_seed(20261009)
speech = torch.randn(2, 40, 257, 2) * .1
noise = torch.randn_like(speech) * .3
speech[:, :, :128] = 0
noise[:, :, 128:] = 0
raw = speech + noise
teacher = speech + noise * .1
same, _ = bin_guard_loss(teacher, speech, raw, teacher, teacher)
clean, _ = bin_guard_loss(speech, speech, speech, speech, speech)
leak = (speech + noise * .6).requires_grad_(True)
penalty, metrics = bin_guard_loss(leak, speech, raw, teacher, teacher)
penalty.backward()
if float(same) > 1e-8 or float(clean) > 1e-8 or not penalty > 0:
    raise RuntimeError('Invalid identity/clean/noise constraint')
if not torch.isfinite(leak.grad).all() or not leak.grad[:, :, :128].abs().sum() > 0:
    raise RuntimeError('Missing or invalid click gradients')
damage = (speech * .8 + noise * .1).requires_grad_(True)
voice_penalty, detail = bin_guard_loss(damage, speech, raw, teacher, teacher)
voice_penalty.backward()
if not detail['voiceBinRegression'] > 0 or not torch.isfinite(damage.grad).all():
    raise RuntimeError('Voice damage is not protected')
quiet = bin_guard_loss(leak.detach() * .001, speech * .001, raw * .001, teacher * .001, teacher * .001)[0]
if not torch.allclose(quiet, penalty.detach(), rtol=1e-5, atol=1e-7):
    raise RuntimeError('Guard changes under microphone-level attenuation')
zero = torch.zeros_like(raw)
empty, _ = bin_guard_loss(zero, zero, zero, zero, zero)
if not torch.isfinite(empty) or float(empty) != 0:
    raise RuntimeError('Pure silence has invalid loss')
result = {'passed': True, 'unchangedLoss': float(same), 'cleanIdentityLoss': float(clean),
          'noiseLeakLoss': float(penalty.detach()), 'voiceDamageLoss': float(voice_penalty.detach()),
          'attenuationInvariant': True, 'silenceSafe': True, 'gradientFinite': True}
Path(args.output).write_text(json.dumps(result, indent=2), encoding='utf8')
print(json.dumps(result))
