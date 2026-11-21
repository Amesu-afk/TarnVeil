"""Training-only supervision before the shipped attenuation sigmoid saturates."""
import torch
import torch.nn.functional as F


def attenuation_logits(head, batch, frames):
    # Same [B*T, 6, 257] layout as model.py; larger raw value suppresses more.
    return head.reshape(batch, frames, 2, 3, 257).permute(0, 1, 2, 4, 3)[..., 0].reshape(batch, frames * 2, 257)


def logit_terms(student, teacher, raw, clean):
    """Fixed four-branch training batch: clean, quiet noise, noise, mixture."""
    power = raw.square().sum(-1)
    weights = power / power.sum(-1, keepdim=True).clamp_min(1e-16)
    # exp(-softplus(raw-6)) == sigmoid(6-raw). The noise target is zero gain.
    # softplus(6-raw) is BCEWithLogits(6-raw, 0), without its vanishing gain derivative.
    noise = (F.softplus(6 - student[1:3]) * weights[1:3]).sum(-1).mean()
    keep_clean = ((student[0] - teacher[0]).square() * weights[0]).sum(-1).mean()
    voice_power = clean[3].square().sum(-1)
    noise_power = (raw[3] - clean[3]).square().sum(-1)
    foreground = voice_power / (voice_power + noise_power + 1e-16)
    keep_voice = ((student[3] - teacher[3]).square() * weights[3] * foreground.sqrt()).sum(-1).mean()
    mixed_noise = (F.softplus(6 - student[3]) * weights[3] * (1 - foreground).pow(4)).sum(-1).mean()
    return keep_clean, keep_voice, noise, mixed_noise


def check_gradients():
    # Compare analytic sigmoid with the actual model formula and check direction.
    raw = torch.tensor([-8., 0., 6., 12.], requires_grad=True)
    assert torch.allclose(torch.exp(-F.softplus(raw - 6)), torch.sigmoid(6 - raw))
    loss = F.softplus(6 - raw).sum()
    loss.backward()
    assert torch.isfinite(raw.grad).all() and (raw.grad < 0).all()
    assert abs(float(raw.grad[0])) > .99
    return {'zeroGainTargetGradientFinite': True, 'gradientDescentIncreasesRawSuppressionLogit': True,
            'gradientAtAlmostUnityGain': float(raw.grad[0]), 'trainingOnly': True}
