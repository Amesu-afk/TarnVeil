"""Isolated model variant: fine-grid phase from inputs already present in ONNX."""
import torch
from torch import nn
from smartnet.model import TarnVeilSmartNet


class FinePhaseEncoder(nn.Module):
    def __init__(self, original):
        super().__init__()
        self.net = original.net
        conv = self.net[0]
        assert conv.in_channels == 6 and conv.kernel_size == (5,)
        self.phase_projection = nn.Conv1d(4, conv.out_channels, 5, stride=2, padding=2, bias=False)
        nn.init.zeros_(self.phase_projection.weight)

    def forward(self, value):
        merged = self.net[0](value[:, :6]) + self.phase_projection(value[:, 6:])
        return self.net[2](self.net[1](merged))


class FinePhaseSmartNet(TarnVeilSmartNet):
    def __init__(self, config):
        super().__init__(config)
        assert self.subframes == 2 and self.fine_synthesis
        self.encoder1 = FinePhaseEncoder(self.encoder1)

    def _fine_features(self, fine_spectrum, batch, frames):
        original = super()._fine_features(fine_spectrum, batch, frames)
        # Phase is bounded and defined at zero; this does not amplify waveform inputs.
        magnitude = torch.sqrt(fine_spectrum.square().sum(-1) + 1e-12)
        phase = fine_spectrum / magnitude[..., None]
        phase = phase.permute(0, 1, 2, 4, 3).reshape(batch, frames, 4, self.fine_bins)
        widened = phase.unsqueeze(-1).expand(*phase.shape, 2).reshape(*phase.shape[:-1], -1)
        return torch.cat([original, widened[..., :self.config.bins]], dim=2)


def create_fine_phase(config, state, allow_initial_projection=False):
    model = FinePhaseSmartNet(config)
    if allow_initial_projection:
        missing, unexpected = model.load_state_dict(state, strict=False)
        assert missing == ['encoder1.phase_projection.weight'] and not unexpected
    else:
        model.load_state_dict(state)
    return model


def check_zero_projection_identity(student, teacher):
    maximum = 0.
    student.eval()
    teacher.eval()
    with torch.no_grad():
        for level in [1., .01, 0.]:
            h, q = teacher.initial_state(1)
            spectrum = torch.randn(1, 3, 513, 2) * .01 * level
            fine = torch.randn(1, 3, 2, 257, 2) * .01 * level
            before = teacher(spectrum, h, q, fine_spectrum=fine)
            after = student(spectrum, h, q, fine_spectrum=fine)
            maximum = max(maximum, max(float((x - y).abs().max()) for x, y in zip(before, after)))
    assert maximum == 0., maximum
    return {'untrainedProjectionExactlyPreservesTeacher': True, 'maxDifference': maximum,
            'extraInputState': False, 'extraLookaheadSamples': 0}
