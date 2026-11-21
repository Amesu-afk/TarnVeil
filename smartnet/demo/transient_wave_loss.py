"""Short event-window reconstruction against actual clean waveform targets."""
import torch


def transient_wave_loss(synth, enhanced, reference, raw, old, previous, levels):
    def decode(spectrum):
        return synth(spectrum)[:, 512:-512]

    def energy(audio):
        return audio.unfold(-1, 96, 48).square().mean(-1)

    wave, target, mixture = decode(enhanced), decode(reference), decode(raw)
    error = energy(wave - target)
    voice, noise = energy(target), energy(mixture - target)
    with torch.no_grad():
        best = torch.minimum(energy(decode(old) - target), energy(decode(previous) - target))
    floor = (voice + noise) * 1e-4
    floor = floor + (target.square().mean(1) + (mixture - target).square().mean(1))[:, None] * 1e-5
    floor = floor.clamp_min(1e-18)
    event = (noise > noise.amax(1, keepdim=True) * .02) & (noise > (.0002 * levels[:, None]).square())
    normalized = torch.log1p(error / (voice * .02 + noise * .05 + floor))
    relative = torch.log((error + floor) / (best + floor)).clamp_min(0)
    selected = normalized * event
    event_error = selected.sum() / event.sum().clamp_min(1)
    event_tail = selected.topk(max(1, selected.shape[1] // 20), dim=1).values.mean()
    guard = relative.mean() + relative.topk(max(1, relative.shape[1] // 10), dim=1).values.mean()
    loss = event_error + event_tail + 2 * guard
    return loss, {'transientError': event_error.detach(), 'transientTail': event_tail.detach(),
                  'transientRegression': guard.detach()}
