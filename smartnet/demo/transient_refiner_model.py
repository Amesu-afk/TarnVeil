"""Small causal attenuation refiner over a frozen held-level SmartNet."""
import math
import torch
from quiet_input_model import LevelConditionedSmartNet


class TransientRefinerSmartNet(LevelConditionedSmartNet):
    feature_channels = 5
    history_frames = 2

    def __init__(self, config, channels=16, max_cut=.6, complex_strength=0., filter_taps=1, future_frames=0, bound_to_output=False, nonamplifying=False, history_frames=2, band_context=False, activation_floor=0.):
        super().__init__(config)
        if self.subframes != 2 or not self.fine_synthesis:
            raise ValueError('Refiner requires two fine synthesis subframes')
        if not isinstance(channels, int) or not 4 <= channels <= 64:
            raise ValueError('Invalid refiner width')
        if not math.isfinite(max_cut) or not 0 < max_cut < 1:
            raise ValueError('Invalid attenuation bound')
        if not math.isfinite(complex_strength) or not 0 <= complex_strength <= .3:
            raise ValueError('Invalid complex refinement bound')
        if type(filter_taps) is not int or not 1 <= filter_taps <= 4 or (filter_taps > 1 and not complex_strength):
            raise ValueError('Invalid causal complex filter taps')
        self.filter_taps = filter_taps
        if type(history_frames) is not int or not 2 <= history_frames <= 32:
            raise ValueError('Invalid past fine-frame context')
        self.history_frames = history_frames
        if type(future_frames) is not int or not 0 <= future_frames <= 4:
            raise ValueError('Invalid offline future context')
        self.future_frames = future_frames
        if type(bound_to_output) is not bool:
            raise ValueError('Invalid correction output bound')
        self.bound_to_output = bound_to_output
        if type(nonamplifying) is not bool:
            raise ValueError('Invalid nonamplifying refinement option')
        self.nonamplifying = nonamplifying
        if type(band_context) is not bool:
            raise ValueError('Invalid whole-spectrum band context')
        self.band_context = band_context
        if not math.isfinite(activation_floor) or not 0 <= activation_floor <= .5:
            raise ValueError('Invalid refinement activity floor')
        self.activation_floor = activation_floor
        self.feature_channels = 5 + 2 * (filter_taps - 1) + (8 if band_context else 0)
        self.raw_state_size = (filter_taps - 1) * self.fine_bins * 2
        self.refiner_config = {'channels': channels, 'max_cut': max_cut, 'complex_strength': complex_strength,
                               'filter_taps': filter_taps, 'future_frames': future_frames, 'bound_to_output': bound_to_output,
                               'nonamplifying': nonamplifying}
        self.refiner_config['history_frames'] = history_frames
        self.refiner_config['band_context'] = band_context
        self.refiner_config['activation_floor'] = activation_floor
        self.base_hidden_size = config.hidden_size + 1
        self.refiner_state_size = self.feature_channels * self.history_frames * self.fine_bins
        self.refiner = torch.nn.Sequential(
            torch.nn.Conv2d(self.feature_channels, channels, (history_frames + 1 + future_frames, 7)),
            torch.nn.SiLU(),
            torch.nn.Conv2d(channels, channels, (1, 5), padding=(0, 2)),
            torch.nn.SiLU(),
            torch.nn.Conv2d(channels, 1 + 2 * filter_taps if complex_strength else 1, 1),
        )
        torch.nn.init.zeros_(self.refiner[-1].weight)
        torch.nn.init.zeros_(self.refiner[-1].bias)
        with torch.no_grad():
            self.refiner[-1].bias[0] = -3.

    def initial_state(self, batch_size, device='cpu'):
        hidden, previous = super().initial_state(batch_size, device)
        history = torch.zeros(1, batch_size, self.refiner_state_size + self.raw_state_size, device=device)
        return torch.cat((hidden, history), -1), previous

    def forward(self, spectrum, hidden, previous_log_magnitude, previous_spectrum=None,
                fine_spectrum=None, pause_merge=None):
        if self.future_frames and torch.onnx.is_in_onnx_export():
            raise RuntimeError('Offline future-context prototype has no streaming/export contract')
        base_hidden = hidden[..., :self.base_hidden_size].contiguous()
        history = hidden[0, :, self.base_hidden_size:self.base_hidden_size + self.refiner_state_size].reshape(
            spectrum.shape[0], self.feature_channels, self.history_frames, self.fine_bins)
        enhanced, carried, magnitude, auxiliary = super().forward(
            spectrum, base_hidden, previous_log_magnitude, previous_spectrum,
            fine_spectrum, pause_merge)
        batch, frames = spectrum.shape[:2]
        raw = fine_spectrum.reshape(batch, frames * 2, self.fine_bins, 2)
        raw_power = raw.square().sum(-1)
        output_power = enhanced.square().sum(-1)
        gain = self.frame_gain[..., None].expand(-1, -1, 2).reshape(batch, frames * 2, 1)
        raw_log = torch.log1p(10 * torch.sqrt(raw_power + 1e-18) * gain)
        output_log = torch.log1p(10 * torch.sqrt(output_power + 1e-18) * gain)
        mask_real = (enhanced[..., 0] * raw[..., 0] + enhanced[..., 1] * raw[..., 1]) / (raw_power + 1e-18)
        mask_imag = (enhanced[..., 1] * raw[..., 0] - enhanced[..., 0] * raw[..., 1]) / (raw_power + 1e-18)
        speech = torch.sigmoid(auxiliary[..., :1]).unsqueeze(2).expand(-1, -1, 2, -1)
        speech = speech.reshape(batch, frames * 2, 1).expand(-1, -1, self.fine_bins)
        features = torch.stack((raw_log, output_log, mask_real.clamp(-2, 2),
                                mask_imag.clamp(-2, 2), speech), dim=1)
        references = [raw]
        if self.filter_taps > 1:
            raw_history = hidden[0, :, -self.raw_state_size:].reshape(batch, self.filter_taps - 1, self.fine_bins, 2)
            raw_context = torch.cat((raw_history, raw), dim=1)
            phase_features = []
            for lag in range(1, self.filter_taps):
                past = raw_context[:, self.filter_taps - 1 - lag:raw_context.shape[1] - lag]
                references.append(past)
                denominator = (raw_power * past.square().sum(-1)).clamp_min(1e-18).sqrt()
                coherence_real = (raw[..., 0] * past[..., 0] + raw[..., 1] * past[..., 1]) / denominator
                coherence_imag = (raw[..., 1] * past[..., 0] - raw[..., 0] * past[..., 1]) / denominator
                phase_features.extend((coherence_real.clamp(-1, 1), coherence_imag.clamp(-1, 1)))
            features = torch.cat((features, torch.stack(phase_features, dim=1)), dim=1)
        if self.band_context:
            # Local frequency convolutions otherwise cannot distinguish a
            # broadband onset from an isolated bin's voice transition. Supply
            # four coarse band levels of raw and processed audio to every bin.
            bands = []
            for value in (raw_log, output_log):
                for start, end in ((0, 64), (64, 128), (128, 192), (192, 257)):
                    bands.append(value[:, :, start:end].mean(-1, keepdim=True).expand(-1, -1, self.fine_bins))
            features = torch.cat((features, torch.stack(bands, dim=1)), dim=1)
        # The first convolution consumes only past and current fine frames.
        # More past context changes state size, not the audio lookahead.
        # Future context is restricted to labelled offline prototypes below.
        context = torch.nn.functional.pad(torch.cat((history, features), dim=2), (3, 3))
        if self.future_frames:
            # Offline feasibility experiment. A streaming implementation must
            # buffer these future fine frames explicitly before graph export.
            context = torch.nn.functional.pad(context, (0, 0, 0, self.future_frames))
        logits = self.refiner(context)
        neutral = torch.sigmoid(logits.new_tensor(-3.))
        attenuation = (1 - self.refiner_config['max_cut'] * (torch.sigmoid(logits[:, 0]) - neutral)).clamp(
            1 - self.refiner_config['max_cut'], 1.)
        refined = enhanced * attenuation[..., None]
        if self.refiner_config['complex_strength']:
            for tap, source in enumerate(references):
                delta = torch.tanh(logits[:, 1 + 2*tap:3 + 2*tap]).permute(0, 2, 3, 1) * self.refiner_config['complex_strength']
                if self.bound_to_output:
                    ratio = (output_power.clamp_min(1e-18) / source.square().sum(-1).clamp_min(1e-18)).clamp(max=1).sqrt()
                    ratio = torch.where(output_power > 0, ratio, torch.zeros_like(ratio))
                    delta = delta * ratio[..., None]
                real = source[..., 0] * delta[..., 0] - source[..., 1] * delta[..., 1]
                imag = source[..., 0] * delta[..., 1] + source[..., 1] * delta[..., 0]
                refined = refined + torch.stack((real, imag), dim=-1)
        if self.nonamplifying:
            refined_power = refined.square().sum(-1)
            tiny = torch.finfo(refined.dtype).tiny
            ratio = (output_power / refined_power.clamp_min(tiny)).clamp(min=tiny, max=1)
            scale = torch.where(output_power > 0, ratio.sqrt(), torch.zeros_like(ratio))
            scale = torch.where(refined_power > output_power, scale, torch.ones_like(scale))
            refined = refined * scale[..., None]
        if self.activation_floor:
            # Inference-only dead zone for an already trained refiner. Leave
            # small corrections exactly neutral, with a continuous transition
            # to full correction between one and two times the floor.
            tiny = torch.finfo(refined.dtype).tiny
            activity = ((refined - enhanced).square().sum(-1) / output_power.clamp_min(tiny)).clamp_min(tiny).sqrt()
            weight = (activity/self.activation_floor - 1).clamp(0, 1)
            mixed = enhanced + (refined - enhanced) * weight[..., None]
            refined = torch.where((weight > 0)[..., None], mixed, enhanced)
        cold = base_hidden.abs().sum(dim=(0, 2)) == 0
        first = torch.arange(frames * 2, device=spectrum.device) < 2
        refined = torch.where((cold[:, None] & first[None, :])[..., None, None], enhanced, refined)
        state = torch.cat((history, features), dim=2)[:, :, -self.history_frames:].reshape(1, batch, self.refiner_state_size)
        if self.filter_taps > 1:
            state = torch.cat((state, raw_context[:, -(self.filter_taps - 1):].reshape(1, batch, self.raw_state_size)), -1)
        return refined, torch.cat((carried, state), -1), magnitude, auxiliary
