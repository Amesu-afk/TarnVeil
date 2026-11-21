"""Training-only protection of noise-dominated and speech-dominated FFT bins."""
import torch


def bin_guard_loss(enhanced, reference, raw, old, previous):
    voice = reference.square().sum(-1)
    noise = (raw - reference).square().sum(-1)
    total = voice + noise
    floor = total.mean((1, 2), keepdim=True) * .001
    voice_floor = voice.mean((1, 2), keepdim=True) * .001
    scale = (total + floor).clamp_min(1e-16)
    # Labels come from actual clean/noise sources, never a guessed runtime VAD.
    noisy = (noise > 4 * voice) & (noise > floor)
    voiced = (voice > 4 * noise) & (voice > voice_floor)
    with torch.no_grad():
        noise_limit = torch.minimum(old.square().sum(-1), previous.square().sum(-1))
        voice_limit = torch.minimum((old - reference).square().sum(-1),
                                    (previous - reference).square().sum(-1))
    noise_excess = (enhanced.square().sum(-1) - noise_limit).clamp_min(0) / scale
    voice_excess = ((enhanced - reference).square().sum(-1) - voice_limit).clamp_min(0) / scale
    def constrained(values, mask):
        weighted = values * mask
        mean = weighted.sum() / mask.sum().clamp_min(1)
        # Rare corrupt consonants must not disappear in the mean of all bins.
        tail = weighted.flatten(1).topk(max(1, weighted[0].numel() // 20), dim=1).values.mean()
        return mean + tail
    noise_guard = constrained(noise_excess, noisy)
    voice_guard = constrained(voice_excess, voiced)
    loss = noise_guard + voice_guard
    return loss, {'noiseBinRegression': noise_guard.detach(), 'voiceBinRegression': voice_guard.detach()}
