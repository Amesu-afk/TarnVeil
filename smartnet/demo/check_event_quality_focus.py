"""Check selective improvement pressure without dropping voice protection."""
import json
import torch
from wave_tail_loss import FineSynthesis
from relative_quality_loss import relative_quality_loss

torch.set_num_threads(2)
torch.manual_seed(20261115)
synth = FineSynthesis()
wave = torch.randn(2, 160, 512)*.02
clean = torch.view_as_real(torch.fft.rfft(wave))
baseline = clean + torch.randn_like(clean)*.0001
balanced, _ = relative_quality_loss(synth, baseline, clean, clean, baseline, baseline, torch.ones(2))
focused, metrics = relative_quality_loss(synth, baseline, clean, clean, baseline, baseline, torch.ones(2), focus='events')
assert focused < balanced and metrics['qualityEvents'] == 0
assert metrics['qualityFocusAverage'] == 0 and metrics['qualityFocusTail'] == 0
assert metrics['qualityVoiceGuard'] == 0
damaged, damage = relative_quality_loss(synth, clean*.8, clean, clean, baseline, baseline, torch.ones(2), focus='events')
assert damaged > focused and damage['qualityVoiceGuard'] > 0
noise_wave = torch.zeros_like(wave); noise_wave[:, 60:62, 240:245] = .1
raw = clean + torch.view_as_real(torch.fft.rfft(noise_wave))
output = raw.clone().requires_grad_(True)
loss, noisy = relative_quality_loss(synth, output, clean, raw, baseline, baseline, torch.ones(2), focus='events')
assert noisy['qualityEvents'] > 0 and noisy['qualityFocusAverage'] == noisy['qualityEvents']
loss.backward()
assert torch.isfinite(output.grad).all() and output.grad.abs().sum() > 0
quiet = []
for attenuation in [15, 30]:
    level = 10**(-attenuation/20)
    scaled, _ = relative_quality_loss(synth, output*level, clean*level, raw*level, baseline*level, baseline*level,
                                     torch.ones(2)*level, focus='events')
    difference = abs(float(scaled.detach()-loss.detach()))
    assert difference < 1e-4
    quiet.append({'attenuationDB': attenuation, 'lossDifference': difference})
zero, _ = relative_quality_loss(synth, clean*0, clean*0, clean*0, clean*0, clean*0, torch.ones(2), focus='events')
assert zero == 0
try:
    relative_quality_loss(synth, clean, clean, clean, clean, clean, torch.ones(2), focus='unknown')
    raise AssertionError('Unknown focus accepted')
except ValueError:
    pass
print(json.dumps({'passed': True, 'alreadyAcceptableCleanSpeechNotPushedForTinyErrorGains': True,
                  'voiceDamageStillPenalized': True, 'knownAddedEventsReceiveGradient': True,
                  'quietScaleChecks': quiet, 'finiteGradients': True, 'silenceZeroLoss': True,
                  'boundary': 'Formula checks, not an audible or independent-device quality claim'}))
