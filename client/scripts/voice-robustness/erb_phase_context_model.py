"""Optional fine-bin phase-history features; no waveform branch or lookahead."""
import torch
from torch import nn

from erb_core_model import ErbCoreCRN


class PhaseHead(nn.Module):
    def __init__(self, base):
        super().__init__()
        self.base = base
        self.phase = nn.Sequential(nn.Conv2d(6, 16, 1), nn.SiLU(), nn.Conv2d(16, 2, 1))
        with torch.no_grad():
            self.phase[-1].weight.zero_()
            self.phase[-1].bias.zero_()

    def forward(self, features):
        # Original5 fine features +6 new phase features +8 expanded ERB codes.
        original = torch.cat([features[:, :5], features[:, 11:]], 1)
        return self.base(original) + self.phase(features[:, 5:11])


def phase_step(current, previous):
    real, imag = current.unbind(-1)
    old_real, old_imag = previous.unbind(-1)
    a = (current.square().sum(-1) + 1e-20).sqrt()
    b = (previous.square().sum(-1) + 1e-20).sqrt()
    denominator = a * b + 1e-12
    return (real * old_real + imag * old_imag) / denominator, \
        (imag * old_real - real * old_imag) / denominator, (a - b) / (a + b + 1e-8)


class ErbPhaseContextCRN(ErbCoreCRN):
    def __init__(self):
        super().__init__()
        self.fine_head = PhaseHead(self.fine_head)

    def load_base_state(self, state):
        values = self.state_dict()
        for name, value in state.items():
            target = 'fine_head.base.' + name[len('fine_head.'):] if name.startswith('fine_head.') else name
            assert target in values and values[target].shape == value.shape
            values[target] = value
        self.load_state_dict(values, strict=True)

    def features(self, spectrum, state):
        coarse, fine, updated = super().features(spectrum, state)
        history = state.get('phase_spectrum', spectrum.new_zeros(spectrum.shape[0], 2, 257, 2))
        joined = torch.cat([history, spectrum], 1)
        previous, twice_previous = joined[:, 1:-1], joined[:, :-2]
        real, imag, magnitude = phase_step(spectrum, previous)
        old_real, old_imag, old_magnitude = phase_step(previous, twice_previous)
        acceleration_real = real * old_real + imag * old_imag
        acceleration_imag = imag * old_real - real * old_imag
        features = torch.stack([real, imag, acceleration_real, acceleration_imag,
                                magnitude, old_magnitude], 1).permute(0, 1, 3, 2)
        updated['phase_spectrum'] = joined[:, -2:]
        return coarse, torch.cat([fine, features], 1), updated
