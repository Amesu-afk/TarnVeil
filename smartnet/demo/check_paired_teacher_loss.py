"""Verify the processed clean target, gradients and scale invariance."""
import json
import torch
from wave_tail_loss import FineSynthesis
from paired_teacher_loss import paired_teacher_loss

torch.set_num_threads(2)
torch.manual_seed(20261102)
synth = FineSynthesis()
clean = torch.randn(2, 160, 257, 2)*.1
noise = torch.randn_like(clean)*.04
desired = clean*.8
ideal, _ = paired_teacher_loss(synth, desired, desired, clean+noise, clean, torch.ones(2))
assert ideal.item() == 0
output = (clean+noise).clone().requires_grad_(True)
loss, _ = paired_teacher_loss(synth, output, desired, clean+noise, clean, torch.ones(2))
loss.backward()
assert torch.isfinite(loss) and torch.isfinite(output.grad).all() and output.grad.abs().sum() > 0
quiet, _ = paired_teacher_loss(synth, output*.0316227766, desired*.0316227766,
                              (clean+noise)*.0316227766, clean*.0316227766, torch.ones(2)*.0316227766)
error = abs(float(quiet.detach()-loss.detach()))
assert error < 1e-5
zero, _ = paired_teacher_loss(synth, clean*0, clean*0, clean*0, clean*0, torch.ones(2))
assert zero.item() == 0
long_context_rows = []
for warmup in [3840, 7680]:
    candidate = (clean + noise).clone().requires_grad_(True)
    contextual, _ = paired_teacher_loss(synth, candidate, desired, clean+noise, clean,
                                        torch.ones(2), warmup_samples=warmup)
    contextual.backward()
    assert torch.isfinite(candidate.grad).all() and candidate.grad.abs().sum() > 0
    scaled, _ = paired_teacher_loss(synth, candidate*.0316227766, desired*.0316227766,
                                    (clean+noise)*.0316227766, clean*.0316227766,
                                    torch.ones(2)*.0316227766, warmup_samples=warmup)
    delta = abs(float(scaled.detach() - contextual.detach()))
    assert delta < 1e-5
    long_context_rows.append({'warmupSamples': warmup, 'finiteGradient': True,
                              'attenuationLossMaxError': delta})
try:
    paired_teacher_loss(synth, clean[:, :4], desired[:, :4], (clean+noise)[:, :4],
                        clean[:, :4], torch.ones(2), warmup_samples=3840)
except ValueError:
    pass
else:
    raise AssertionError('Short context crop must be rejected')
guarded_output = (desired*.5).clone().requires_grad_(True)
guarded_loss, guarded_metrics = paired_teacher_loss(synth, guarded_output, desired, clean, clean,
                                                   torch.ones(2), preserved=desired, preserve_weight=6.)
assert guarded_metrics['pairedPreserveOutsideClicks'] > 0
guarded_loss.backward()
assert torch.isfinite(guarded_output.grad).all() and guarded_output.grad.abs().sum() > 0
_, better_metrics = paired_teacher_loss(synth, clean, desired, clean, clean, torch.ones(2),
                                        preserved=desired, preserve_weight=6.)
assert better_metrics['pairedPreserveOutsideClicks'] == 0
_, relative_metrics = paired_teacher_loss(synth, guarded_output.detach(), desired, clean, clean,
                                          torch.ones(2), preserved=desired, preserve_weight=6.,
                                          preserve_normalization='baseline-error')
assert relative_metrics['pairedPreserveOutsideClicks'] > guarded_metrics['pairedPreserveOutsideClicks']
relative_loss, _ = paired_teacher_loss(synth, guarded_output, desired, clean, clean,
                                       torch.ones(2), preserved=desired, preserve_weight=6.,
                                       preserve_normalization='baseline-error')
scaled_relative, _ = paired_teacher_loss(synth, guarded_output*.0316227766, desired*.0316227766,
                                         clean*.0316227766, clean*.0316227766, torch.ones(2)*.0316227766,
                                         preserved=desired*.0316227766, preserve_weight=6.,
                                         preserve_normalization='baseline-error')
assert abs(float(relative_loss.detach()-scaled_relative.detach())) < 1e-4
print(json.dumps({'passed':True,'processedCleanTargetLoss':ideal.item(),
                  'finiteGradient':True,'attenuationLossMaxError':error,'silenceLoss':zero.item(),
                  'targetIsProcessedSpeech':True,'originalSpeechQualityStillRequiresEvaluation':True,
                  'contextWarmupChecks':long_context_rows,'shortCropRejected':True,
                  'voiceDamageOutsideClicksPenalized':True,'actualSpeechImprovementNotPenalized':True,
                  'baselineErrorNormalizationStrongerForCleanSpeech':True,
                  'baselineErrorNormalizationAttenuationInvariant':True}))
