"""Check labels against known noise, including a sharp clean-speech transient."""
import json
import torch
from click_localization_loss import click_localization_loss


torch.set_num_threads(2)
torch.manual_seed(20261112)
basis = torch.fft.irfft(torch.view_as_complex(torch.eye(514).reshape(514, 257, 2)), n=512).T
t = torch.arange(512) / 48000
voice = (.04 * torch.sin(2 * torch.pi * 220 * t))[None, None, :].expand(1, 32, -1).clone()
voice[0, 20, 240:243] += .3  # A sharp sound belonging to the original voice.
noise = torch.zeros_like(voice)
noise[0, 10, 120:123] = torch.tensor([.3, -.2, .1])
clean = torch.view_as_real(torch.fft.rfft(voice))
raw = torch.view_as_real(torch.fft.rfft(voice + noise))
correct = torch.full_like(voice, -4.)
correct[0, 10, 120:123] = 4.
good, metrics = click_localization_loss(correct, raw, clean, basis, torch.ones(1), 8)
wrong_voice = correct.clone()
wrong_voice[0, 20, 240:243] = 4.
voice_error, _ = click_localization_loss(wrong_voice, raw, clean, basis, torch.ones(1), 8)
missed, _ = click_localization_loss(torch.full_like(voice, -4.), raw, clean, basis, torch.ones(1), 8)
assert voice_error > good and missed > good
assert abs(float(metrics['localizationPositiveFraction']) - 3/(24*480)) < 1e-7
scale_checks = []
for attenuation in [15, 30]:
    level = 10**(-attenuation/20)
    scaled, _ = click_localization_loss(correct, raw*level, clean*level, basis, torch.tensor([level]), 8)
    difference = abs(float(scaled-good))
    assert difference < 1e-6
    scale_checks.append({'attenuationDB': attenuation, 'lossDifference': difference})
learned = torch.zeros_like(voice, requires_grad=True)
loss, _ = click_localization_loss(learned, raw, clean, basis, torch.ones(1), 8)
loss.backward()
assert torch.isfinite(learned.grad).all()
assert learned.grad[0, 10, 120] < 0 and learned.grad[0, 20, 240] > 0
silent, silence_metrics = click_localization_loss(correct, raw*0, clean*0, basis, torch.ones(1), 8)
closed, _ = click_localization_loss(torch.full_like(voice, -10.), raw*0, clean*0, basis, torch.ones(1), 8)
assert silence_metrics['localizationPositiveFraction'] == 0 and closed < silent
print(json.dumps({'passed': True, 'addedNoiseLocalized': True, 'sharpCleanSpeechProtected': True,
                  'quietScaleChecks': scale_checks, 'gradientFiniteAndDirectionCorrect': True,
                  'silentGateTrainedClosed': True, 'goodLoss': float(good),
                  'missedClickLoss': float(missed), 'falseVoiceEventLoss': float(voice_error),
                  'boundary': 'Label checks do not establish audible improvement'}))
