"""Experimental frozen-mask component constraint, not a true residual-noise gate.

Applying y/x to both sources can attribute nonzero noise and cancelling voice
damage even when y equals the clean target exactly. Use actual reconstruction
for acceptance; this loss is retained to reproduce rejected experiments.
"""
import torch


def relative_component_loss(synth, enhanced, reference, raw, old, previous, levels, voice_weight=2.):
    x = torch.view_as_complex(raw.contiguous())
    clean = torch.view_as_complex(reference.contiguous())
    noise = x - clean
    denominator = x.abs().square().clamp_min(1e-18)

    def wave(value):
        return synth(torch.view_as_real(value).contiguous())[:, 512:-512]

    def energy(audio):
        return audio.unfold(-1, 960, 480).square().mean(-1)

    target, corruption = wave(clean), wave(noise)
    voice_energy, noise_energy = energy(target), energy(corruption)

    def components(value):
        mask = torch.view_as_complex(value.contiguous()) * x.conj() / denominator
        return energy(wave(mask * noise)), energy(wave(mask * clean) - target)

    candidate_noise, candidate_damage = components(enhanced)
    with torch.no_grad():
        old_noise, old_damage = components(old)
        previous_noise, previous_damage = components(previous)
        best_noise = torch.minimum(old_noise, previous_noise)
        best_damage = torch.minimum(old_damage, previous_damage)
    # A raw-noise-normalized linear penalty makes a 20 dB vs 30 dB residual
    # difference almost disappear. Charge its relative increase instead.
    # Floors scale with the real source, so microphone attenuation is neutral.
    noise_floor = (noise_energy + corruption.square().mean(1)[:, None]) * 1e-4
    voice_floor = (voice_energy + target.square().mean(1)[:, None]) * .002
    noise_floor = noise_floor.clamp_min(1e-18)
    voice_floor = voice_floor.clamp_min(1e-18)
    noise_excess = torch.log((candidate_noise + noise_floor) / (best_noise + noise_floor)).clamp_min(0)
    voice_excess = torch.log((candidate_damage + voice_floor) / (best_damage + voice_floor)).clamp_min(0)
    noisy = noise_energy > (.0002 * levels[:, None]).square()
    voiced = voice_energy > (.001 * levels[:, None]).square()
    overlap = noisy & voiced

    def penalty(value, mask):
        selected = value * mask
        mean = selected.sum() / mask.sum().clamp_min(1)
        tail = selected.topk(max(1, selected.shape[1] // 5), dim=1).values.mean()
        return mean + tail

    noise_guard = penalty(noise_excess, noisy)
    overlap_guard = penalty(noise_excess, overlap)
    voice_guard = penalty(voice_excess, voiced)
    loss = noise_guard + 2 * overlap_guard + voice_weight * voice_guard
    return loss, {'relativeNoise': noise_guard.detach(),
                  'relativeOverlapNoise': overlap_guard.detach(),
                  'relativeVoiceDamage': voice_guard.detach()}
