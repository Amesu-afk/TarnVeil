"""Waveform supervision on the same fine Hann overlap-add grid as the client."""
import torch
import torch.nn.functional as F


class FineSynthesis(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.register_buffer('window', F.pad(torch.hann_window(480), (16, 16)))

    def forward(self, spectrum):
        frames = spectrum.shape[1]
        length = (frames - 1) * 240 + 512
        wave = torch.fft.irfft(torch.view_as_complex(spectrum.contiguous()), n=512, dim=-1)
        wave = (wave * self.window).transpose(1, 2)
        numerator = F.fold(wave, (1, length), (1, 512), stride=(1, 240)).reshape(spectrum.shape[0], length)
        squares = self.window.square()[None, :, None].expand(1, 512, frames)
        denominator = F.fold(squares, (1, length), (1, 512), stride=(1, 240)).reshape(length)
        return numerator / denominator.clamp_min(1e-6)


def wave_tail_loss(synth, enhanced, reference, raw, old, previous, levels, component_weight=0., regression_weight=6.):
    # Ignore overlap-add boundaries; these are training crops, not real resets.
    wave = synth(enhanced)[:, 512:-512]
    target = synth(reference)[:, 512:-512]
    mixture = synth(raw)[:, 512:-512]
    with torch.no_grad():
        baseline = synth(old)[:, 512:-512]
        preserve = synth(previous)[:, 512:-512]
    def energy(audio):
        return audio.unfold(-1, 960, 480).square().mean(-1)
    voice, noise = energy(target), energy(mixture - target)
    error = energy(wave - target)
    best = torch.minimum(energy(baseline - target), energy(preserve - target))
    scene = target.square().mean(1).clamp_min(1e-12)
    scale = torch.maximum(voice + noise * .05, scene[:, None] * .002)
    scale = torch.maximum(scale, mixture.square().mean(1)[:, None] * .0001).clamp_min(1e-14)
    # Do not let a good average hide rare bad consonants or overlapping clicks.
    local_regression = (error - best).clamp_min(0) / scale
    count = max(1, local_regression.shape[1] // 5)
    regression = local_regression.mean() + local_regression.topk(count, dim=1).values.mean()
    tail = (error / scale).topk(count, dim=1).values.mean()
    # Preserve the actual weak target in pauses rather than forcing it to zero.
    pause = (voice < (.004 * levels[:, None]).square()) & (noise > (.001 * levels[:, None]).square())
    pause_error = error / (noise + scene[:, None] * .01).clamp_min(1e-14)
    pause_loss = (pause_error * pause).sum() / pause.sum().clamp_min(1)
    projected_gain = (wave * target).sum(1) / target.square().sum(1).clamp_min(1e-12)
    has_voice = target.square().sum(1) > 1e-10
    gain = ((projected_gain - 1).square() * has_voice).sum() / has_voice.sum().clamp_min(1)
    average = (error / scale).mean()
    loss = average + regression_weight * regression + .5 * tail + 2 * pause_loss + 12 * gain
    component_regression = loss.new_zeros(())
    if component_weight:
        # Apply the *mixture's* predicted complex mask to the known clean source.
        # Running the model on clean speech separately would produce another
        # mask and cannot identify what the noisy inference did to the voice.
        x = torch.view_as_complex(raw.contiguous())
        clean = torch.view_as_complex(reference.contiguous())
        denominator = x.abs().square().clamp_min(1e-18)
        def passed_voice(value):
            y = torch.view_as_complex(value.contiguous())
            mask = y * x.conj() / denominator
            masked = torch.view_as_real(mask * clean)
            return synth(masked)[:, 512:-512]
        voice_out = passed_voice(enhanced)
        with torch.no_grad():
            old_voice, previous_voice = passed_voice(old), passed_voice(previous)
            best_noise = torch.minimum(energy(baseline - old_voice), energy(preserve - previous_voice))
            best_voice = torch.minimum(energy(old_voice - target), energy(previous_voice - target))
        noise_regression = (energy(wave - voice_out) - best_noise).clamp_min(0) / (noise + scene[:, None] * .001).clamp_min(1e-14)
        voice_regression = (energy(voice_out - target) - best_voice).clamp_min(0) / (voice + scene[:, None] * .002).clamp_min(1e-14)
        noisy = noise > (.001 * levels[:, None]).square()
        voiced = voice > (.002 * levels[:, None]).square()
        component_regression = ((noise_regression * noisy).sum() / noisy.sum().clamp_min(1)
                                + (voice_regression * voiced).sum() / voiced.sum().clamp_min(1))
        loss = loss + component_weight * component_regression
    return loss, {'waveRegression': regression.detach(), 'waveTail': tail.detach(),
                  'waveGain': gain.detach(), 'wavePause': pause_loss.detach(),
                  'componentRegression': component_regression.detach()}
