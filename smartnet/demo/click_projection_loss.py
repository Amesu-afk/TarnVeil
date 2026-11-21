"""Training-only error projection onto the known added click waveform.

Exact clean output is neutral even for same-phase overlapping sources. This is
not a unique physical split of nonlinear output: correlated speech damage can
also contribute, and full waveform/clean-voice guards remain necessary.
"""
import torch


def click_projection_loss(synth, enhanced, reference, raw, old, previous, levels):
    def windows(value):
        return synth(value)[:, 512:-512].unfold(-1, 96, 48)
    target = windows(reference)
    noise = windows(raw) - target
    energy = noise.square().mean(-1)
    voice = target.square().mean(-1)
    def projected(value):
        dot = ((windows(value) - target) * noise).mean(-1)
        return dot.square() / energy.clamp_min(1e-18)
    actual = projected(enhanced)
    with torch.no_grad():
        best = torch.minimum(projected(old), projected(previous))
    floor = (energy * 1e-4).clamp_min(1e-18)
    event = (energy > energy.amax(1, keepdim=True) * .02) & (energy > (.0002 * levels[:, None]).square())
    overlap = event & (voice > (.001 * levels[:, None]).square())
    score = torch.log1p(actual / (best + floor))
    regression = torch.log((actual + floor) / (best + floor)).clamp_min(0)
    def mean(value, mask):
        return (value * mask).sum() / mask.sum().clamp_min(1)
    average = mean(score, event) + mean(score, overlap)
    tail = (score * event).topk(max(1, score.shape[1] // 20), dim=1).values.mean()
    guard = mean(regression, event)
    loss = average + tail + 2 * guard
    return loss, {'clickProjection':average.detach(), 'clickProjectionTail':tail.detach(),
                  'clickProjectionRegression':guard.detach()}
