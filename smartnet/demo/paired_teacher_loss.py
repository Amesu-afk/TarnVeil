"""Train against frozen V5 processing of clean speech, without y/x attribution.

The desired waveform is f(clean), not the original unprocessed clean source.
Final quality evaluation must still compare against that original source.
"""
import math
import torch


def paired_teacher_loss(synth, enhanced, desired, raw, clean, levels, warmup_samples=512,
                        preserved=None, preserve_weight=0., preserve_normalization='voice'):
    if preserve_normalization not in {'voice', 'baseline-error'}:
        raise ValueError('Invalid preservation normalization')
    if not math.isfinite(preserve_weight) or preserve_weight < 0 or (preserve_weight and preserved is None):
        raise ValueError('Invalid preservation constraint')
    if type(warmup_samples) is not int or warmup_samples < 512:
        raise ValueError('Warmup must cover synthesis boundaries')
    def decode(value):
        wave = synth(value)
        if wave.shape[-1] < warmup_samples + 512 + 96:
            raise ValueError('Training crop is shorter than context warmup')
        return wave[:, warmup_samples:-512]
    def energy(value):
        return value.unfold(-1, 96, 48).square().mean(-1)
    output, target = decode(enhanced), decode(desired).detach()
    speech, noise_wave = decode(clean), decode(raw - clean)
    error, voice, noise = energy(output-target), energy(speech), energy(noise_wave)
    scene = (speech.square().mean(1) + noise_wave.square().mean(1))[:, None]
    floor = (scene * 1e-4).clamp_min(1e-18)
    event = (noise > noise.amax(1, keepdim=True)*.02) & (noise > (.0002*levels[:, None]).square())
    average = (error/(voice + noise*.05 + floor)).mean()
    local = torch.log1p(error/(voice*.01 + noise*.1 + floor)) * event
    events = local.sum()/event.sum().clamp_min(1)
    tail = local.topk(max(1, local.shape[1]//20), dim=1).values.mean()
    guard = error.new_zeros(())
    if preserve_weight:
        baseline = decode(preserved).detach()
        actual_error = energy(output - speech)
        previous_error = energy(baseline - speech)
        guard_scale = voice + noise*.05 + floor
        if preserve_normalization == 'baseline-error':
            # A tiny extra error can materially damage already clean speech.
            # Scale against the actual baseline error instead of allowing a
            # large error budget merely because the voice is loud.
            guard_scale = torch.maximum(previous_error + noise*.05, (voice+noise)*1e-4 + floor)
        regression = (actual_error - previous_error).clamp_min(0)/guard_scale
        off_event = ~event
        masked = regression * off_event
        guard = masked.sum()/off_event.sum().clamp_min(1) + masked.topk(max(1, masked.shape[1]//20), dim=1).values.mean()
    loss = average + events + tail + preserve_weight * guard
    return loss, {'pairedAverage':average.detach(), 'pairedEvents':events.detach(), 'pairedTail':tail.detach(),
                  'pairedPreserveOutsideClicks':guard.detach()}
