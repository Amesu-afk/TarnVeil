"""Exercise component constraints, scale invariance and quiet/silent gradients."""
import argparse
import json
from pathlib import Path
import torch
from wave_tail_loss import FineSynthesis
from relative_component_loss import relative_component_loss

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', required=True)
args = parser.parse_args()
torch.set_num_threads(2)
torch.manual_seed(20261015)
synth = FineSynthesis()
# Disjoint complex bins make speech and noise independent. An estimator that
# passes extra noise while leaving speech identical must incur a noise penalty.
clean = torch.randn(2, 80, 257, 2) * .1
noise = torch.randn_like(clean) * .03
clean[:, :, 128:] = 0
noise[:, :, :128] = 0
raw = clean + noise
teacher = clean + noise * .03
candidate = (clean + noise * .10).clone().requires_grad_(True)
loss, detail = relative_component_loss(synth, candidate, clean, raw, teacher, teacher, torch.ones(2))
loss.backward()
if not (loss > 0 and detail['relativeOverlapNoise'] > 0 and detail['relativeVoiceDamage'] < 1e-8
        and torch.isfinite(candidate.grad).all() and candidate.grad.abs().sum() > 0):
    raise RuntimeError('Residual noise/overlap constraint or gradient failed')
same, _ = relative_component_loss(synth, teacher, clean, raw, teacher, teacher, torch.ones(2))
if same > 1e-8:
    raise RuntimeError('Unchanged teacher must be neutral')
quiet, _ = relative_component_loss(synth, candidate.detach() * .0316227766, clean * .0316227766,
    raw * .0316227766, teacher * .0316227766, teacher * .0316227766, torch.ones(2) * .0316227766)
if abs(float(quiet - loss.detach())) > 2e-5:
    raise RuntimeError('Attenuation changes component constraint')
damaged = (clean * .8 + noise * .03).clone().requires_grad_(True)
voice_loss, voice_detail = relative_component_loss(synth, damaged, clean, raw, teacher, teacher, torch.ones(2))
voice_loss.backward()
if not (voice_detail['relativeVoiceDamage'] > 0 and torch.isfinite(damaged.grad).all()):
    raise RuntimeError('Speech damage protection failed')
zero = torch.zeros_like(raw, requires_grad=True)
silence, _ = relative_component_loss(synth, zero, zero.detach(), zero.detach(), zero.detach(), zero.detach(), torch.ones(2))
silence.backward()
if silence != 0 or not torch.isfinite(zero.grad).all():
    raise RuntimeError('Silence constraint failed')
# Demonstrate why this constraint cannot be used as a universal quality gate.
# Same-phase sources share bins: y == clean is perfect reconstruction, yet the
# frozen y/x mask leaves attributed noise cancelled by attributed voice error.
overlapping_clean = torch.randn(2, 80, 257, 2) * .1
overlapping_raw = overlapping_clean * 1.5
imperfect = overlapping_clean * .5
false_penalty, _ = relative_component_loss(synth, overlapping_clean, overlapping_clean,
    overlapping_raw, imperfect, imperfect, torch.ones(2))
if not torch.isfinite(false_penalty) or not false_penalty > 0:
    raise RuntimeError('Expected frozen-mask cancellation limitation was not reproduced')
result = {'passed': True, 'noiseGradientFinite': True, 'overlapPenaltyActive': True,
          'speechDamagePenaltyActive': True, 'silenceFinite': True,
          'attenuationLossDifference': float(abs(quiet - loss.detach())),
          'exactCleanCanReceiveFalsePenalty': True,
          'exactCleanFalsePenalty': float(false_penalty),
          'notSuitableAsUniversalAcceptanceGate': True}
Path(args.output).write_text(json.dumps(result, indent=2), encoding='utf8')
print(json.dumps(result))
