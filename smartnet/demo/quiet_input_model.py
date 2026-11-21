"""Experimental feature conditioning; the output spectrum keeps its input level."""
import torch
from smartnet.model import TarnVeilSmartNet


class QuietConditionedSmartNet(TarnVeilSmartNet):
    feature_target = .5
    feature_max_gain = 32.

    def _features(self, spectrum, previous_log_magnitude):
        energy = spectrum.square().sum(-1).mean(-1).sqrt()
        self.frame_gain = (self.feature_target / energy.clamp_min(1e-6)).clamp(1., self.feature_max_gain)
        return super()._features(spectrum * self.frame_gain[..., None, None], previous_log_magnitude)

    def _fine_features(self, fine_spectrum, batch, frames):
        return super()._fine_features(fine_spectrum * self.frame_gain[..., None, None, None], batch, frames)

    def forward(self, spectrum, hidden, previous_log_magnitude, previous_spectrum=None,
                fine_spectrum=None, pause_merge=None):
        enhanced, hidden_out, magnitude, auxiliary = super().forward(
            spectrum, hidden, previous_log_magnitude, previous_spectrum, fine_spectrum, pause_merge)
        # At reset, the Hann overlap denominator has not filled yet. Spectral
        # corrections in this first hop can turn tiny edge errors into a loud pop.
        # Infer normally to initialize memory, but synthesize the original first
        # hop. This adds neither lookahead nor another inference.
        cold = hidden.abs().sum(dim=(0, 2)) == 0
        first_hop = torch.arange(enhanced.shape[1], device=enhanced.device) < self.subframes
        raw = fine_spectrum.reshape(spectrum.shape[0], -1, self.fine_bins, 2)
        passthrough = cold[:, None, None, None] & first_hop[None, :, None, None]
        return torch.where(passthrough, raw, enhanced), hidden_out, magnitude, auxiliary


class LevelConditionedSmartNet(QuietConditionedSmartNet):
    """Hold recent input level so a pause does not suddenly amplify noise features.

    One explicit envelope value travels alongside the recurrent state. This is
    causal peak hold with a ~1.4 s half life, not another audio buffer/inference.
    """
    level_decay = .995

    def initial_state(self, batch_size, device='cpu'):
        hidden, previous = super().initial_state(batch_size, device)
        return torch.cat((hidden, torch.zeros(1, batch_size, 1, device=device)), -1), previous

    def _features(self, spectrum, previous_log_magnitude):
        return TarnVeilSmartNet._features(
            self, spectrum * self.frame_gain[..., None, None], previous_log_magnitude)

    def forward(self, spectrum, hidden, previous_log_magnitude, previous_spectrum=None,
                fine_spectrum=None, pause_merge=None):
        previous_level = hidden[0, :, -1:]
        recurrent_hidden = hidden[..., :-1].contiguous()
        energy = spectrum.square().sum(-1).mean(-1).sqrt()
        if spectrum.shape[1] == 1:
            held = torch.maximum(energy, previous_level * self.level_decay)
        else:
            powers = self.level_decay ** torch.arange(1, spectrum.shape[1] + 1,
                                                      device=spectrum.device, dtype=spectrum.dtype)
            accumulated = torch.cummax(energy / powers[None, :], dim=1).values
            held = torch.maximum(accumulated, previous_level) * powers[None, :]
        self.frame_gain = (self.feature_target / held.clamp_min(1e-6)).clamp(1., self.feature_max_gain)
        self.held_input_level = held
        enhanced, hidden_out, magnitude, auxiliary = super().forward(
            spectrum, recurrent_hidden, previous_log_magnitude, previous_spectrum,
            fine_spectrum, pause_merge)
        hidden_out = torch.cat((hidden_out, held[:, -1:].unsqueeze(0)), -1)
        return enhanced, hidden_out, magnitude, auxiliary


def apply_feature_config(model, checkpoint):
    """Keep a native reload consistent with the constants embedded in ONNX."""
    import math
    gain = checkpoint.get('feature_gain', {})
    target, maximum = float(gain.get('target', .5)), float(gain.get('max', 32.))
    if not math.isfinite(target) or target <= 0 or not math.isfinite(maximum) or not 1 <= maximum <= 32:
        raise ValueError('Invalid feature gain configuration')
    model.feature_target, model.feature_max_gain = target, maximum
    return model


def create_conditioned_model(config, checkpoint):
    time_refiner = checkpoint.get('time_refiner')
    if time_refiner and checkpoint.get('transient_refiner'):
        raise ValueError('Mutually exclusive refiner architectures')
    if time_refiner:
        from time_refiner_model import TimeRefinerSmartNet
        return TimeRefinerSmartNet(config, **time_refiner)
    refiner = checkpoint.get('transient_refiner')
    if refiner:
        from transient_refiner_model import TransientRefinerSmartNet
        return TransientRefinerSmartNet(config, **refiner)
    cls = LevelConditionedSmartNet if checkpoint.get('conditioning') == 'held-level' else QuietConditionedSmartNet
    return cls(config)
