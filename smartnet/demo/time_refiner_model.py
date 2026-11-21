"""Small sample-domain correction inside the existing fine analysis windows."""
import math
import torch
from quiet_input_model import LevelConditionedSmartNet


def freeze_localizer_train_correction_head(model):
    """Keep learned gate/features fixed while fitting the separate last output."""
    if not getattr(model, 'localized_gate', False):
        raise ValueError('No supervised localizer to freeze')
    for parameter in model.parameters():
        parameter.requires_grad_(False)
    head = model.refiner[-1]
    if head.out_channels != 2:
        raise ValueError('Expected localizer and correction outputs')
    for parameter in head.parameters():
        parameter.requires_grad_(True)
        mask = torch.ones_like(parameter)
        mask[0] = 0  # The localizer row cannot receive a correction gradient.
        parameter.register_hook(lambda gradient, row_mask=mask: gradient * row_mask.to(gradient.device))


def split_pretrained_localizer(state):
    """Seed two separate branches from a detector with a zero correction head."""
    if any(key.startswith('detector.') for key in state):
        raise ValueError('Detector is already independent')
    result = {}
    for key, value in state.items():
        if not key.startswith('refiner.'):
            result[key] = value
        elif key in {'refiner.4.weight', 'refiner.4.bias'}:
            if value.shape[0] != 2 or torch.count_nonzero(value[1]) != 0:
                raise ValueError('Expected a pretrained detector and a zero correction output')
            result[key] = value[1:].clone()
            result[key.replace('refiner.', 'detector.', 1)] = value[:1].clone()
        else:
            result[key] = value.clone()
            result[key.replace('refiner.', 'detector.', 1)] = value.clone()
    if 'detector.4.weight' not in result:
        raise ValueError('No detector head to separate')
    return result


class TimeRefinerSmartNet(LevelConditionedSmartNet):
    def __init__(self, config, channels=16, max_strength=1.5, input_scale=1., history_frames=0, localized_gate=False, independent_detector=False, bound_history_decay=0., auxiliary_context=False, refiner_feature_max_gain=None, auxiliary_context_gain=1., wide_sample_context=False, onset_feature_context=False, onset_feature_gain=1., spectral_detector=None, spectral_correction=False, phase_carrier_correction=False):
        super().__init__(config)
        if self.subframes != 2 or not self.fine_synthesis:
            raise ValueError('Time refiner requires two fine synthesis subframes')
        if not isinstance(channels, int) or not 4 <= channels <= 64:
            raise ValueError('Invalid time-refiner width')
        if not math.isfinite(max_strength) or not 0 < max_strength <= 2:
            raise ValueError('Invalid time-refiner bound')
        if not math.isfinite(input_scale) or not 1 <= input_scale <= 64:
            raise ValueError('Invalid time-refiner feature scale')
        if type(history_frames) is not int or not 0 <= history_frames <= 8:
            raise ValueError('Invalid time-refiner past context')
        if type(localized_gate) is not bool:
            raise ValueError('Invalid supervised localization option')
        if type(independent_detector) is not bool or (independent_detector and not localized_gate):
            raise ValueError('Independent detector requires supervised localization')
        if not math.isfinite(bound_history_decay) or not 0 <= bound_history_decay <= 1 or (bound_history_decay and not history_frames):
            raise ValueError('A history bound requires stored past frames and decay in 0..1')
        if type(auxiliary_context) is not bool:
            raise ValueError('Invalid auxiliary feature context')
        if not math.isfinite(auxiliary_context_gain) or not 0<=auxiliary_context_gain<=1 or (not auxiliary_context and auxiliary_context_gain!=1):
            raise ValueError('Invalid auxiliary ablation gain')
        if refiner_feature_max_gain is not None and (not math.isfinite(refiner_feature_max_gain) or not 1<=refiner_feature_max_gain<=32):
            raise ValueError('Invalid independent correction feature gain')
        if type(wide_sample_context) is not bool:
            raise ValueError('Invalid sample context option')
        if type(onset_feature_context) is not bool or not math.isfinite(onset_feature_gain) or not 0<=onset_feature_gain<=1 or (not onset_feature_context and onset_feature_gain!=1):
            raise ValueError('Invalid onset context/ablation gain')
        if spectral_detector is not None and (not isinstance(spectral_detector,dict) or not independent_detector):
            raise ValueError('Spectral detector requires an independent localized branch')
        if type(spectral_correction) is not bool or (spectral_correction and (not history_frames or not independent_detector or not auxiliary_context or onset_feature_context)):
            raise ValueError('Spectral correction requires past context, auxiliary features and an independent detector')
        if type(phase_carrier_correction) is not bool or (phase_carrier_correction and not spectral_correction):
            raise ValueError('A phase carrier requires the spectral correction path')
        self.feature_channels = 3 + (config.auxiliary_outputs if auxiliary_context else 1) + (2 if onset_feature_context else 0)
        self.localized_gate = localized_gate
        self.independent_detector = independent_detector
        self.refiner_outputs = 2 if localized_gate and not independent_detector else 1
        self.time_refiner_config = {'channels': channels, 'max_strength': max_strength, 'input_scale': input_scale,
                                    'history_frames': history_frames, 'localized_gate': localized_gate,
                                    'independent_detector': independent_detector,
                                    'bound_history_decay': bound_history_decay,
                                    'auxiliary_context': auxiliary_context,
                                    'auxiliary_context_gain': auxiliary_context_gain,
                                    'wide_sample_context': wide_sample_context,
                                    'onset_feature_context': onset_feature_context,
                                    'onset_feature_gain': onset_feature_gain,
                                    'spectral_detector': spectral_detector,
                                    'spectral_correction':spectral_correction,
                                    'refiner_feature_max_gain': refiner_feature_max_gain}
        if phase_carrier_correction:self.time_refiner_config['phase_carrier_correction']=True
        self.base_hidden_size = config.hidden_size + 1
        self.history_frames = history_frames
        self.refiner_state_size = self.feature_channels * history_frames * 512
        sample = torch.arange(512, dtype=torch.float64)
        frequency = torch.arange(257, dtype=torch.float64)
        angle = 2 * torch.pi * sample[:, None] * frequency[None, :] / 512
        cosine, sine = torch.cos(angle), torch.sin(angle)
        sine[:, 0] = 0
        sine[:, -1] = 0
        weights = torch.full((257,), 2., dtype=torch.float64)
        weights[0] = weights[-1] = 1.
        inverse = torch.stack((cosine * weights / 512, -sine * weights / 512), -1).reshape(512, 514)
        forward = torch.stack((cosine.T, -sine.T), 1).reshape(514, 512)
        self.register_buffer('ifft_basis', inverse.float())
        self.register_buffer('fft_basis', forward.float())
        self.register_buffer('correction_support', torch.nn.functional.pad(torch.ones(480), (16, 16)))
        sample_kernel,sample_dilation=(17,32) if wide_sample_context else (5,16)
        sample_padding=(sample_kernel-1)*sample_dilation//2
        self.refiner = torch.nn.Sequential(
            torch.nn.Conv1d(self.feature_channels, channels, 9, padding=4), torch.nn.SiLU(),
            torch.nn.Conv1d(channels, channels, 9, padding=16, dilation=4), torch.nn.SiLU(),
            torch.nn.Conv1d(channels,self.refiner_outputs,sample_kernel,padding=sample_padding,dilation=sample_dilation),
        )
        if history_frames:
            # Historical fine windows only: no additional future hop is read.
            self.refiner = torch.nn.Sequential(
                torch.nn.Conv2d(self.feature_channels, channels, (history_frames + 1, 9), padding=(0, 4)), torch.nn.SiLU(),
                torch.nn.Conv2d(channels, channels, (1, 9), padding=(0, 16), dilation=(1, 4)), torch.nn.SiLU(),
                torch.nn.Conv2d(channels,self.refiner_outputs,(1,sample_kernel),padding=(0,sample_padding),dilation=(1,sample_dilation)),
            )
        torch.nn.init.zeros_(self.refiner[-1].weight)
        torch.nn.init.zeros_(self.refiner[-1].bias)
        if spectral_correction:
            if phase_carrier_correction:
                from spectral_carrier_correction import SpectralCarrierCorrection
                self.refiner=SpectralCarrierCorrection(self.feature_channels,channels,history_frames,self.fft_basis,self.ifft_basis)
            else:
                from spectral_correction import SpectralCorrection
                self.refiner=SpectralCorrection(self.feature_channels,channels,history_frames,self.fft_basis,self.ifft_basis)
        self.detector_state_size=0
        if spectral_detector is not None:
            from causal_spectral_detector import CausalSpectralDetector
            self.detector=CausalSpectralDetector(self.feature_channels,config.auxiliary_outputs,**spectral_detector)
            self.detector_state_size=self.detector.hidden_size
            self.time_refiner_config['spectral_detector']=self.detector.config.copy()
        elif independent_detector:
            import copy
            self.detector = copy.deepcopy(self.refiner)

    def initial_state(self, batch_size, device='cpu'):
        hidden, previous = super().initial_state(batch_size, device)
        if self.history_frames:
            history = torch.zeros(1, batch_size, self.refiner_state_size, device=device)
            hidden = torch.cat((hidden, history), -1)
        if self.detector_state_size:
            hidden=torch.cat((hidden,torch.zeros(1,batch_size,self.detector_state_size,device=device)),-1)
        return hidden, previous

    def forward(self, spectrum, hidden, previous_log_magnitude, previous_spectrum=None,
                fine_spectrum=None, pause_merge=None):
        base_hidden = hidden[..., :self.base_hidden_size].contiguous()
        enhanced, carried, magnitude, auxiliary = super().forward(
            spectrum, base_hidden, previous_log_magnitude, previous_spectrum, fine_spectrum, pause_merge)
        self.base_enhanced = enhanced
        batch, frames = spectrum.shape[:2]
        raw = fine_spectrum.reshape(batch, frames * 2, self.fine_bins, 2)
        raw_wave = torch.nn.functional.linear(raw.flatten(-2), self.ifft_basis)
        filtered_wave = torch.nn.functional.linear(enhanced.flatten(-2), self.ifft_basis)
        frame_gain = self.frame_gain
        if self.time_refiner_config['refiner_feature_max_gain'] is not None:
            frame_gain = (self.feature_target / self.held_input_level.clamp_min(1e-6)).clamp(1.,self.time_refiner_config['refiner_feature_max_gain'])
        gain = frame_gain[..., None].expand(-1, -1, 2).reshape(batch, frames * 2, 1)
        auxiliary_channels = auxiliary if self.time_refiner_config['auxiliary_context'] else auxiliary[..., :1]
        probabilities = torch.sigmoid(auxiliary_channels).unsqueeze(2).expand(-1,-1,2,-1)
        probabilities = probabilities.reshape(batch,frames*2,-1).unsqueeze(-1).expand(-1,-1,-1,512)
        if self.time_refiner_config['auxiliary_context']:
            probabilities = torch.cat((probabilities[:,:,:1],probabilities[:,:,1:]*self.time_refiner_config['auxiliary_context_gain']),dim=2)
        before, after = raw_wave * gain, filtered_wave * gain
        scale = self.time_refiner_config['input_scale']
        features = torch.cat((torch.stack((before * scale,after * scale,(before-after)*scale),dim=2),probabilities),dim=2)
        if self.time_refiner_config['onset_feature_context']:
            # Sign-independent attack ratios inside an already available fine
            # window. No additional future frame or runtime audio buffer.
            samples=before.reshape(-1,1,512)
            short=torch.nn.functional.avg_pool1d(samples.square(),5,stride=1,padding=2)
            background=torch.nn.functional.avg_pool1d(samples.square(),97,stride=1,padding=48).clamp_min(1e-12)
            difference=torch.nn.functional.pad(samples[...,1:]-samples[...,:-1],(1,0))
            high=torch.nn.functional.avg_pool1d(difference.square(),5,stride=1,padding=2)
            onset=torch.cat((torch.sqrt(short/background),torch.sqrt(high/background)),dim=1).clamp(0,8)
            onset=onset.reshape(batch,frames*2,2,512)*self.time_refiner_config['onset_feature_gain']
            features=torch.cat((features,onset),dim=2)
        if self.history_frames:
            features = features.permute(0, 2, 1, 3)
            history = hidden[0, :, self.base_hidden_size:self.base_hidden_size+self.refiner_state_size].reshape(batch, self.feature_channels, self.history_frames, 512)
            context = torch.cat((history, features), dim=2)
            predictions = self.refiner(context).permute(0, 2, 1, 3)
            if self.independent_detector and not self.detector_state_size:
                self.local_click_logits = self.detector(context)[:, 0]
            carried = torch.cat((carried, context[:, :, -self.history_frames:].reshape(1, batch, -1)), -1)
        else:
            predictions = self.refiner(features.reshape(batch * frames * 2,self.feature_channels,512)).reshape(batch, frames * 2, self.refiner_outputs, 512)
            if self.independent_detector and not self.detector_state_size:
                self.local_click_logits = self.detector(features.reshape(batch * frames * 2,self.feature_channels,512)).reshape(batch, frames * 2, 512)
        if self.detector_state_size:
            sample_features=features.permute(0,2,1,3) if self.history_frames else features
            detector_hidden=hidden[...,self.base_hidden_size+self.refiner_state_size:].contiguous()
            self.local_click_logits,detector_carried=self.detector(raw,enhanced,gain,auxiliary,sample_features,detector_hidden)
            carried=torch.cat((carried,detector_carried),dim=-1)
        local = predictions[:, :, -1]
        if self.localized_gate and not self.independent_detector:
            self.local_click_logits = predictions[:, :, 0]
        envelope = torch.nn.functional.avg_pool1d(before.reshape(-1, 1, 512).square(), 9, stride=1, padding=4)
        local_energy = envelope.reshape(batch, frames * 2, 512)
        if self.time_refiner_config['bound_history_decay']:
            # Reuse past feature state; no new future hop or audio buffer.
            # A frame-wide bound permits a soft tail after input samples stop.
            historical_energy = context[:, 0].square().mean(-1) / (scale * scale)
            tail_energy = historical_energy[:, self.history_frames:]
            decay = self.time_refiner_config['bound_history_decay']
            for lag in range(1, self.history_frames + 1):
                previous = historical_energy[:, self.history_frames - lag:historical_energy.shape[1] - lag]
                tail_energy = torch.maximum(tail_energy, previous * (decay ** (2 * lag)))
            local_energy = torch.maximum(local_energy, tail_energy[..., None])
        bound = torch.where(local_energy > 0, local_energy.clamp_min(1e-12).sqrt(), torch.zeros_like(local_energy))
        self.local_correction_logits=local
        self.correction_bound=bound
        self.correction_gain=gain
        correction = self.time_refiner_config['max_strength'] * bound * torch.tanh(local) / gain
        if self.localized_gate:
            correction = correction * torch.sigmoid(self.local_click_logits)
        correction = correction * self.correction_support
        delta = torch.nn.functional.linear(correction, self.fft_basis).reshape(batch, frames * 2, self.fine_bins, 2)
        refined = enhanced - delta
        cold = base_hidden.abs().sum(dim=(0, 2)) == 0
        first = torch.arange(frames * 2, device=spectrum.device) < 2
        refined = torch.where((cold[:, None] & first[None, :])[..., None, None], enhanced, refined)
        return refined, carried, magnitude, auxiliary
