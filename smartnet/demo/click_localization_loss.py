"""Supervise mechanical-corruption locations using the known added waveform."""
import torch
import torch.nn.functional as F


def click_localization_loss(logits, raw, clean, inverse_basis, levels, history_frames=0):
    if logits.shape != (*raw.shape[:2], 512):
        raise ValueError('Localization shape differs from fine windows')
    noise = F.linear((raw-clean).flatten(-2), inverse_basis).abs().detach()
    maximum = noise.amax((1, 2), keepdim=True)
    threshold = torch.maximum(maximum*.04, levels[:, None, None]*.00002)
    labels = (noise > threshold).to(logits.dtype)
    start = max(2, history_frames)
    logits, labels = logits[:, start:, 16:-16], labels[:, start:, 16:-16]
    if not logits.numel():
        raise ValueError('Insufficient localization context')
    positive = (F.softplus(-logits)*labels).sum()/labels.sum().clamp_min(1)
    negative = (F.softplus(logits)*(1-labels)).sum()/(1-labels).sum().clamp_min(1)
    # Balanced classes, with an extra charge for changing a voice-only sample.
    # This weighting does not yield calibrated real-world event probabilities.
    loss = positive + 3*negative
    return loss, {'localizationPositive':positive.detach(),'localizationNegative':negative.detach(),
                  'localizationPositiveFraction':labels.mean().detach()}
