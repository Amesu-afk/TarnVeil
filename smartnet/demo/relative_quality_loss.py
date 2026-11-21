"""Original-speech waveform target with local guards against both baselines.

This uses actual output error, not attribution through an inferred y/x mask.
An oracle minimum is only a training constraint, not a runtime selector.
"""
import math
import torch


def relative_quality_loss(synth, enhanced, clean, raw, production, previous, levels,
                          regression_weight=6., warmup_samples=512, focus='balanced'):
    if focus not in {'balanced', 'events'}:
        raise ValueError('Invalid quality focus')
    if not math.isfinite(regression_weight) or regression_weight < 0:
        raise ValueError('Invalid regression weight')
    if type(warmup_samples) is not int or warmup_samples < 512:
        raise ValueError('Invalid context warmup')
    def decode(value):
        wave = synth(value)
        if wave.shape[-1] < warmup_samples + 512 + 96:
            raise ValueError('Crop is shorter than supervision warmup')
        return wave[:, warmup_samples:-512]
    def energy(wave):
        return wave.unfold(-1, 96, 48).square().mean(-1)
    output, target, mixture = decode(enhanced), decode(clean), decode(raw)
    with torch.no_grad():
        shipped, candidate = decode(production), decode(previous)
    voice, noise = energy(target), energy(mixture-target)
    error = energy(output-target)
    best = torch.minimum(energy(shipped-target), energy(candidate-target))
    scene = (target.square().mean(1) + (mixture-target).square().mean(1))[:, None]
    floor = ((voice+noise)*1e-5 + scene*1e-6).clamp_min(1e-18)
    relative = torch.log1p(error/torch.maximum(best, floor))
    event = (noise > noise.amax(1, keepdim=True)*.02) & (noise > (.0002*levels[:, None]).square())
    outside = ~event
    # The floor keeps near-perfect/numerically silent windows well-conditioned.
    # Permit 0.1 dB local error growth before charging the regression penalty.
    growth = (torch.log((error+floor)/(best+floor)) - math.log(10)*.1/10).clamp_min(0)
    outside_growth = growth*outside
    guard = outside_growth.sum()/outside.sum().clamp_min(1)
    guard_tail = outside_growth.topk(max(1, growth.shape[1]//20), dim=1).values.mean()
    events = (relative*event).sum()/event.sum().clamp_min(1)
    event_guard = (growth*event).sum()/event.sum().clamp_min(1)
    tail = relative.topk(max(1, relative.shape[1]//20), dim=1).values.mean()
    focus_average = events if focus == 'events' else relative.mean()
    focus_tail = (relative*event).topk(max(1, relative.shape[1]//20), dim=1).values.mean() if focus == 'events' else tail
    projected = (output*target).sum(1)/target.square().sum(1).clamp_min(1e-18)
    voiced = target.square().sum(1) > 1e-18
    gain = ((projected-1).square()*voiced).sum()/voiced.sum().clamp_min(1)
    loss = .5*focus_average + 2*events + .2*focus_tail + regression_weight*(guard+guard_tail) + .5*event_guard + 12*gain
    return loss, {'qualityAverage':relative.mean().detach(),'qualityEvents':events.detach(),
                  'qualityTail':tail.detach(),'qualityVoiceGuard':guard.detach(),
                  'qualityVoiceGuardTail':guard_tail.detach(),'qualityEventGuard':event_guard.detach(),
                  'qualityGain':gain.detach(),'qualityFocusAverage':focus_average.detach(),
                  'qualityFocusTail':focus_tail.detach()}
