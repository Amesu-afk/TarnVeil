"""Fine-tune input levels with spectral or production-grid waveform constraints."""
import argparse
import json
import math
import random
import sys
import time
from pathlib import Path
import numpy as np
import onnx
import onnxruntime as ort
import soundfile as sf
import torch

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root', required=True)
parser.add_argument('--repo-root', help='Repository assets when executing a frozen source snapshot')
parser.add_argument('--checkpoint', required=True, help='Native shipped checkpoint')
parser.add_argument('--resume', help='Optional previous feature-conditioned weights')
parser.add_argument('--exclude-corpus', action='append', required=True)
parser.add_argument('--output', required=True)
parser.add_argument('--steps', type=int, default=8000)
parser.add_argument('--conditioning', choices=['per-frame', 'held-level', 'transient-refiner', 'time-refiner'], default='per-frame')
parser.add_argument('--regression-scope', choices=['scene', 'frame'], default='scene')
parser.add_argument('--regression-weight', type=float)
parser.add_argument('--objective', choices=['spectral', 'wave-tail', 'paired-teacher', 'relative-quality', 'click-localization', 'smear-quality', 'smear-direct', 'component-smear','component-detector'], default='spectral')
parser.add_argument('--quality-focus', choices=['balanced', 'events'], default='balanced')
parser.add_argument('--event-ratio-db', type=float, nargs=2, metavar=('MIN', 'MAX'), help='Training-only click peak / local clean speech peak range')
parser.add_argument('--preserve-checkpoint', help='Frozen previous candidate for wave-tail constraints')
parser.add_argument('--paired-preserve-weight', type=float, default=0.)
parser.add_argument('--paired-preserve-normalization', choices=['voice', 'baseline-error'], default='voice')
parser.add_argument('--learning-rate', type=float, default=1e-5)
parser.add_argument('--seed', type=int, default=20261006)
parser.add_argument('--segment-seconds', type=float, default=1.)
parser.add_argument('--component-weight', type=float, default=0.)
parser.add_argument('--component-localizer-labels',choices=['support','change','event-change','source-attack'],default='support')
parser.add_argument('--component-event-normalization',choices=['scene','event'],default='scene')
parser.add_argument('--component-known-events',action='store_true')
parser.add_argument('--component-attack-weight',type=float,default=0.)
parser.add_argument('--relative-component-weight', type=float, default=0.)
parser.add_argument('--relative-voice-weight', type=float, default=2.)
parser.add_argument('--transient-wave-weight', type=float, default=0.)
parser.add_argument('--click-projection-weight', type=float, default=0.)
parser.add_argument('--refiner-input-scale', type=float)
parser.add_argument('--time-refiner-history', type=int)
parser.add_argument('--time-refiner-bound-history-decay', type=float)
parser.add_argument('--time-refiner-channels', type=int)
parser.add_argument('--time-refiner-localized-gate', action='store_true')
parser.add_argument('--time-refiner-auxiliary-context', action='store_true')
parser.add_argument('--time-refiner-wide-sample-context', action='store_true')
parser.add_argument('--time-refiner-onset-feature-context',action='store_true')
parser.add_argument('--time-refiner-onset-feature-gain',type=float)
parser.add_argument('--time-refiner-auxiliary-context-gain', type=float)
parser.add_argument('--refiner-feature-max-gain', type=float)
parser.add_argument('--independent-detector', action='store_true')
parser.add_argument('--spectral-detector',action='store_true')
parser.add_argument('--spectral-correction',action='store_true')
parser.add_argument('--phase-carrier-correction',action='store_true')
parser.add_argument('--detector-reset-each-frame',action='store_true')
parser.add_argument('--localization-weight', type=float, default=0.)
parser.add_argument('--refiner-max-cut', type=float)
parser.add_argument('--refiner-complex-strength', type=float)
parser.add_argument('--refiner-filter-taps', type=int)
parser.add_argument('--refiner-future-frames', type=int, default=0, help='Offline prototype only; disables ONNX export')
parser.add_argument('--refiner-bound-to-output', action='store_true')
parser.add_argument('--refiner-nonamplifying', action='store_true')
parser.add_argument('--refiner-history-frames', type=int)
parser.add_argument('--refiner-band-context', action='store_true')
parser.add_argument('--training-mouse-file', action='append', default=[], help='Additional noise-only mouse recordings; never supply mixed voice')
parser.add_argument('--bin-guard-weight', type=float, default=0.)
parser.add_argument('--augmentation-profile', choices=['balanced', 'click-guard', 'weak-click-guard', 'overlap-click-guard'], default='balanced')
parser.add_argument('--checkpoint-every', type=int, default=0)
parser.add_argument('--trainable', choices=['all', 'mask-head', 'decoder', 'refiner', 'correction-head','detector'], default='all')
parser.add_argument('--feature-target', type=float, help='Override the feature target inherited from resume')
parser.add_argument('--feature-max-gain', type=float, help='Override base feature gain independently of correction features')
args = parser.parse_args()
if args.regression_weight is None:
    args.regression_weight = 6. if args.objective in {'wave-tail', 'relative-quality', 'smear-quality'} else 3.
if args.steps <= 0:
    parser.error('--steps must be positive')
if args.objective in {'wave-tail', 'paired-teacher', 'relative-quality', 'smear-quality', 'smear-direct'} and not args.preserve_checkpoint:
    parser.error('Waveform objectives require --preserve-checkpoint')
if args.quality_focus != 'balanced' and args.objective != 'relative-quality':
    parser.error('Event focus requires relative-quality objective')
if args.event_ratio_db and (not all(math.isfinite(v) for v in args.event_ratio_db) or not -120<=args.event_ratio_db[0]<=args.event_ratio_db[1]<=24 or args.augmentation_profile == 'balanced'):
    parser.error('Event ratios require a guarded augmentation profile and ordered finite dB within -120..24')
if not math.isfinite(args.paired_preserve_weight) or args.paired_preserve_weight < 0:
    parser.error('--paired-preserve-weight must be finite and nonnegative')
if args.paired_preserve_weight and args.objective != 'paired-teacher':
    parser.error('--paired-preserve-weight requires paired-teacher')
if args.paired_preserve_normalization != 'voice' and not args.paired_preserve_weight:
    parser.error('Baseline-error normalization requires an enabled preservation penalty')
if not .7 <= args.segment_seconds <= 4:
    parser.error('--segment-seconds must be between .7 and 4')
if not math.isfinite(args.component_weight) or args.component_weight < 0:
    parser.error('--component-weight must be finite and nonnegative')
if args.component_weight and args.objective != 'wave-tail':
    parser.error('--component-weight requires --objective wave-tail')
if (args.component_localizer_labels!='support' or args.component_event_normalization!='scene') and args.objective not in {'component-smear','component-detector'}:
    parser.error('Component localizer labels/normalization require a component objective')
if args.component_localizer_labels=='source-attack' and args.objective!='component-detector':
    parser.error('Source attack localization is a detector-only objective')
if args.component_known_events and (args.objective not in {'component-smear','component-detector'} or not args.event_ratio_db):
    parser.error('Known component events require an event-ratio component objective')
if not math.isfinite(args.component_attack_weight) or args.component_attack_weight<0:
    parser.error('--component-attack-weight must be finite and nonnegative')
if args.component_attack_weight and (args.objective!='component-smear' or args.trainable!='refiner'):
    parser.error('Attack supervision requires frozen-base component correction training')
if not math.isfinite(args.relative_component_weight) or args.relative_component_weight < 0:
    parser.error('--relative-component-weight must be finite and nonnegative')
if args.relative_component_weight and args.objective != 'wave-tail':
    parser.error('--relative-component-weight requires --objective wave-tail')
if not math.isfinite(args.relative_voice_weight) or args.relative_voice_weight < 0:
    parser.error('--relative-voice-weight must be finite and nonnegative')
if not math.isfinite(args.transient_wave_weight) or args.transient_wave_weight < 0:
    parser.error('--transient-wave-weight must be finite and nonnegative')
if args.transient_wave_weight and args.objective != 'wave-tail':
    parser.error('--transient-wave-weight requires --objective wave-tail')
if not math.isfinite(args.click_projection_weight) or args.click_projection_weight < 0:
    parser.error('--click-projection-weight must be finite and nonnegative')
if args.click_projection_weight and args.objective != 'wave-tail':
    parser.error('--click-projection-weight requires --objective wave-tail')
if args.refiner_input_scale is not None and (not math.isfinite(args.refiner_input_scale) or not 1 <= args.refiner_input_scale <= 64):
    parser.error('--refiner-input-scale must be between 1 and 64')
if args.refiner_input_scale is not None and args.conditioning != 'time-refiner':
    parser.error('--refiner-input-scale requires --conditioning time-refiner')
if args.time_refiner_history is not None and (args.conditioning != 'time-refiner' or not 0 <= args.time_refiner_history <= 8):
    parser.error('--time-refiner-history requires time-refiner and 0..8 past fine windows')
if args.time_refiner_bound_history_decay is not None and (args.conditioning != 'time-refiner' or not math.isfinite(args.time_refiner_bound_history_decay) or not 0<=args.time_refiner_bound_history_decay<=1):
    parser.error('History bound decay requires time-refiner and a finite value in 0..1')
if args.time_refiner_channels is not None and (args.conditioning != 'time-refiner' or not 4 <= args.time_refiner_channels <= 64):
    parser.error('--time-refiner-channels requires time-refiner and width 4..64')
if args.time_refiner_localized_gate and args.conditioning != 'time-refiner':
    parser.error('Localized gate requires time-refiner')
if args.time_refiner_auxiliary_context and args.conditioning!='time-refiner':
    parser.error('Auxiliary context requires time-refiner')
if args.time_refiner_wide_sample_context and args.conditioning!='time-refiner':
    parser.error('Wide sample context requires time-refiner')
if args.time_refiner_onset_feature_context and args.conditioning!='time-refiner':
    parser.error('Onset feature context requires time-refiner')
if args.time_refiner_onset_feature_gain is not None and (not args.time_refiner_onset_feature_context or not math.isfinite(args.time_refiner_onset_feature_gain) or not 0<=args.time_refiner_onset_feature_gain<=1):
    parser.error('Onset ablation requires enabled context and gain 0..1')
if args.time_refiner_auxiliary_context_gain is not None and (not args.time_refiner_auxiliary_context or not math.isfinite(args.time_refiner_auxiliary_context_gain) or not 0<=args.time_refiner_auxiliary_context_gain<=1):
    parser.error('Auxiliary ablation requires enabled context and gain 0..1')
if args.refiner_feature_max_gain is not None and (args.conditioning!='time-refiner' or not math.isfinite(args.refiner_feature_max_gain) or not 1<=args.refiner_feature_max_gain<=32):
    parser.error('Independent refiner gain requires time-refiner and finite gain 1..32')
if args.feature_max_gain is not None and (not math.isfinite(args.feature_max_gain) or not 1<=args.feature_max_gain<=32):
    parser.error('Invalid base feature gain')
if args.objective=='component-smear' and (args.conditioning!='time-refiner' or args.trainable!='refiner'):
    parser.error('Component supervision requires a frozen base and trainable time refiner')
if args.objective=='component-detector' and (args.conditioning!='time-refiner' or args.trainable!='detector' or not args.independent_detector):
    parser.error('Component detector training requires an independent localized detector')
if args.trainable=='detector' and args.objective!='component-detector':
    parser.error('Detector-only optimization requires component-detector')
if args.spectral_detector and (args.conditioning!='time-refiner' or not args.independent_detector):
    parser.error('Spectral detector requires independent time-refiner branch')
if args.detector_reset_each_frame and not args.spectral_detector:
    parser.error('Context reset ablation requires spectral detector')
if args.spectral_correction and (args.conditioning!='time-refiner' or not args.time_refiner_history or not args.time_refiner_auxiliary_context or not args.independent_detector or args.trainable!='refiner' or args.objective!='component-smear'):
    parser.error('Spectral correction requires independent past-context component correction training')
if args.phase_carrier_correction and not args.spectral_correction:
    parser.error('Phase carrier correction requires --spectral-correction')
if not math.isfinite(args.localization_weight) or args.localization_weight < 0:
    parser.error('Localization weight must be finite and nonnegative')
if args.localization_weight and (not args.time_refiner_localized_gate or args.objective != 'relative-quality'):
    parser.error('Localization loss requires localized time-refiner and relative-quality')
if args.objective == 'click-localization' and (args.conditioning != 'time-refiner' or not args.time_refiner_localized_gate or args.trainable != 'refiner'):
    parser.error('Standalone localization requires localized time-refiner and trainable refiner')
if args.trainable == 'correction-head' and (args.conditioning != 'time-refiner' or not args.time_refiner_localized_gate or args.objective != 'relative-quality' or args.localization_weight):
    parser.error('Fixed-localizer correction requires localized time-refiner, relative-quality and no localization loss')
if args.independent_detector and (args.conditioning != 'time-refiner' or not args.time_refiner_localized_gate or args.objective not in {'relative-quality', 'smear-quality','component-smear','component-detector'} or args.trainable not in {'refiner','detector'} or args.localization_weight):
    parser.error('Independent detector requires a localized time-refiner and separate detector/correction optimization')
if args.refiner_max_cut is not None and (not math.isfinite(args.refiner_max_cut) or not 0 < args.refiner_max_cut <= .9):
    parser.error('--refiner-max-cut must be between 0 and .9')
if args.refiner_max_cut is not None and args.conditioning != 'transient-refiner':
    parser.error('--refiner-max-cut requires --conditioning transient-refiner')
if args.refiner_complex_strength is not None and (not math.isfinite(args.refiner_complex_strength) or not 0 <= args.refiner_complex_strength <= .3):
    parser.error('--refiner-complex-strength must be between 0 and .3')
if args.refiner_complex_strength is not None and args.conditioning != 'transient-refiner':
    parser.error('--refiner-complex-strength requires --conditioning transient-refiner')
if args.refiner_filter_taps is not None and (args.conditioning != 'transient-refiner' or not 1 <= args.refiner_filter_taps <= 4):
    parser.error('--refiner-filter-taps requires transient-refiner and 1..4 causal taps')
if args.refiner_future_frames and (args.conditioning != 'transient-refiner' or not 0 <= args.refiner_future_frames <= 4):
    parser.error('--refiner-future-frames requires transient-refiner and 0..4 future fine windows')
if args.refiner_bound_to_output and args.conditioning != 'transient-refiner':
    parser.error('--refiner-bound-to-output requires transient-refiner')
if args.refiner_nonamplifying and args.conditioning != 'transient-refiner':
    parser.error('--refiner-nonamplifying requires transient-refiner')
if args.refiner_history_frames is not None and (args.conditioning != 'transient-refiner' or not 2 <= args.refiner_history_frames <= 32):
    parser.error('--refiner-history-frames requires transient-refiner and 2..32 past fine frames')
if args.refiner_band_context and args.conditioning != 'transient-refiner':
    parser.error('--refiner-band-context requires transient-refiner')
if not math.isfinite(args.learning_rate) or args.learning_rate <= 0:
    parser.error('--learning-rate must be finite and positive')
if not math.isfinite(args.bin_guard_weight) or args.bin_guard_weight < 0:
    parser.error('--bin-guard-weight must be finite and nonnegative')
if args.bin_guard_weight and args.objective != 'wave-tail':
    parser.error('--bin-guard-weight requires --objective wave-tail')
if args.checkpoint_every < 0:
    parser.error('--checkpoint-every must be nonnegative')
if args.feature_target is not None and (not math.isfinite(args.feature_target) or args.feature_target <= 0):
    parser.error('--feature-target must be finite and positive')
if not math.isfinite(args.regression_weight) or args.regression_weight < 0:
    parser.error('--regression-weight must be finite and nonnegative')
root = Path(args.repo_root).resolve() if args.repo_root else Path(__file__).resolve().parents[2]
project, out = Path(args.project_root).resolve(), Path(args.output).resolve()
out.mkdir(parents=True, exist_ok=True)
sys.path.insert(0, str(project))
from smartnet.model import SmartNetConfig, TarnVeilSmartNet
from smartnet.export_onnx import SubframeExport
from smartnet.train import stft
from quiet_input_model import QuietConditionedSmartNet, LevelConditionedSmartNet, apply_feature_config, create_conditioned_model
from wave_tail_loss import FineSynthesis, wave_tail_loss
from bin_guard_loss import bin_guard_loss
from relative_component_loss import relative_component_loss
from transient_wave_loss import transient_wave_loss
from click_projection_loss import click_projection_loss
from paired_teacher_loss import paired_teacher_loss
from relative_quality_loss import relative_quality_loss
from click_localization_loss import click_localization_loss
from event_ratio_augmentation import scale_event_ratios
from event_ratio_augmentation import event_regions
from smear_target import hann_click_target
from smear_quality_loss import smear_quality_loss
from smear_direct_loss import smear_direct_loss
from component_smear_loss import component_smear_loss

seed = args.seed
rng = np.random.default_rng(seed)
torch.set_num_threads(2)
torch.manual_seed(seed)
if not torch.cuda.is_available():
    raise RuntimeError('This isolated trainer requires the existing local GPU')
parent = torch.load(args.checkpoint, map_location='cpu', weights_only=True)
config = SmartNetConfig(**parent['model_config'])
teacher = TarnVeilSmartNet(config).eval()
teacher.load_state_dict(parent['model'])
options = ort.SessionOptions()
options.intra_op_num_threads = options.inter_op_num_threads = 1
shipped = ort.InferenceSession(str(root / 'client/smartnet-assets/smartnet-v54-psa.onnx'), options, providers=['CPUExecutionProvider'])
feed = {'spectrum': rng.normal(0, .1, (1, 1, 513, 2)).astype('float32'),
        'fine_spectrum': rng.normal(0, .1, (1, 1, 2, 257, 2)).astype('float32'),
        'hidden': np.zeros((1, 1, 512), 'float32'), 'previous_log_magnitude': np.zeros((1, 513), 'float32')}
with torch.no_grad():
    actual = teacher(torch.from_numpy(feed['spectrum']), torch.from_numpy(feed['hidden']),
                     torch.from_numpy(feed['previous_log_magnitude']), fine_spectrum=torch.from_numpy(feed['fine_spectrum']))
parity = max(float(np.max(abs(a.numpy() - b))) for a, b in zip(actual[:3], shipped.run(None, feed)[:3]))
if parity > 2e-5:
    raise RuntimeError(f'Native parent differs from shipped ONNX: {parity}')
exclude, excluded_noise, excluded_speakers = set(), set(), set()
for path in args.exclude_corpus:
    manifest = json.loads(Path(path).read_text('utf8'))
    exclude.update(str(Path(s['speech']).resolve()) for s in manifest['scenes'])
    excluded_noise.update(str(Path(s['noise']).resolve()) for s in manifest['scenes'] if s.get('noise'))
    excluded_speakers.update(manifest.get('heldOutSpeakers', []))

def read(path):
    wave, rate = sf.read(path, dtype='float32', always_2d=True)
    if rate != 48000:
        raise ValueError('Expected 48 kHz')
    return wave[:48000 * 12].mean(1)

speech, clean_paths = [], []
def collect(paths, limit):
    random.Random(seed).shuffle(paths)
    added = 0
    for path in paths:
        if str(path.resolve()) in exclude:
            continue
        try:
            wave = read(path)
        except (ValueError, RuntimeError):
            continue
        if len(wave) < 16000 or np.max(abs(wave)) < 1e-3:
            continue
        speech.append(wave)
        clean_paths.append(str(path.resolve()))
        added += 1
        if added == limit:
            break

collect(sorted((root / 'smartnet/datasets/curated48/extracted/datasets_fullband/clean_fullband/russian_speech').rglob('*.wav')), 192)
native_speakers = sorted(p for p in (project / 'data/vctk48').iterdir() if p.is_dir() and p.name not in excluded_speakers)
random.Random(seed).shuffle(native_speakers)
for speaker in native_speakers[:32]:
    collect(sorted(speaker.glob('*.wav')), 6)
noise_groups, noise_paths, noise_labels = [], [], []
for kind in ['mouse_click', 'user_mouse', 'computer_keyboard', 'typing', 'user_keyboard', 'clickety_clack', 'clicking', 'general']:
    paths = sorted((project / 'data/mechanical48/train' / kind).glob('*.wav'))
    random.Random(seed).shuffle(paths)
    group = []
    for path in paths[:32]:
        if str(path.resolve()) in excluded_noise:
            continue
        try:
            wave = read(path)
        except (ValueError, RuntimeError):
            continue
        if np.max(abs(wave)) < 1e-5:
            continue
        group.append(wave)
        noise_paths.append(str(path.resolve()))
    if group:
        noise_groups.append(group)
        noise_labels.append(kind)
additional_mouse_sources = []
if args.training_mouse_file:
    import hashlib
    group = []
    for source in args.training_mouse_file:
        path = Path(source).resolve()
        if str(path) in excluded_noise:
            raise ValueError('Additional mouse recording is excluded evaluation noise')
        audio, rate = sf.read(path, dtype='float32', always_2d=True)
        if rate != 48000 or not np.isfinite(audio).all():
            raise ValueError('Additional mouse source must contain finite 48 kHz noise-only audio')
        wave = audio.mean(1)
        if len(wave) < 16000 or np.max(abs(wave)) < 1e-5:
            raise ValueError('Additional mouse source is empty or too short')
        group.append(wave)
        noise_paths.append(str(path))
        additional_mouse_sources.append({'path': str(path), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
                                          'noiseOnlyLabelFromFilename': True, 'samples': len(wave)})
    # The added microphone/mouse recording supplements the general mouse group.
    # Keep ordinary noise groups intact and retain half the batch as clean speech.
    noise_groups.append(group)
    noise_labels.append('additional_mouse')
if len(speech) < 128 or len(noise_groups) < 4:
    raise RuntimeError('Insufficient balanced sources')
if set(clean_paths) & exclude or set(noise_paths) & excluded_noise:
    raise RuntimeError('Evaluation source overlap')
sources = {'seed': seed, 'clean': clean_paths, 'noise': noise_paths, 'excludedSpeakers': sorted(excluded_speakers),
           'sourceFileDisjointFromExcludedEvaluation': True, 'originalTrainingExposureUnknown': True, 'deviceDisjoint': False,
           'sourceFileDisjointFromEvaluation': not bool(additional_mouse_sources),
           'additionalMouseSources': additional_mouse_sources}
(out / 'training-sources.json').write_text(json.dumps(sources, indent=2), encoding='utf8')
print(json.dumps({'parentParity': parity, 'cleanSources': len(speech), 'noiseSources': len(noise_paths),
                  'nativeSpeakers': len(native_speakers[:32]), 'gpu': torch.cuda.get_device_name(0)}), flush=True)
resume_checkpoint = torch.load(args.resume, map_location='cpu', weights_only=True) if args.resume else parent
initial_config = {**resume_checkpoint, 'conditioning': args.conditioning}
if args.conditioning == 'transient-refiner':
    initial_config['time_refiner'] = None
    initial_config['transient_refiner'] = resume_checkpoint.get('transient_refiner') or {'channels': 16, 'max_cut': .6}
    if args.refiner_max_cut is not None:
        initial_config['transient_refiner'] = {**initial_config['transient_refiner'], 'max_cut': args.refiner_max_cut}
    if args.refiner_complex_strength is not None:
        initial_config['transient_refiner'] = {**initial_config['transient_refiner'], 'complex_strength': args.refiner_complex_strength}
    if args.refiner_filter_taps is not None:
        initial_config['transient_refiner'] = {**initial_config['transient_refiner'], 'filter_taps': args.refiner_filter_taps}
    if args.refiner_future_frames:
        initial_config['transient_refiner'] = {**initial_config['transient_refiner'], 'future_frames': args.refiner_future_frames}
    if args.refiner_bound_to_output:
        initial_config['transient_refiner'] = {**initial_config['transient_refiner'], 'bound_to_output': True}
    if args.refiner_nonamplifying:
        initial_config['transient_refiner'] = {**initial_config['transient_refiner'], 'nonamplifying': True}
    if args.refiner_history_frames is not None:
        initial_config['transient_refiner'] = {**initial_config['transient_refiner'], 'history_frames': args.refiner_history_frames}
    if args.refiner_band_context:
        initial_config['transient_refiner'] = {**initial_config['transient_refiner'], 'band_context': True}
elif args.conditioning == 'time-refiner':
    initial_config['transient_refiner'] = None
    initial_config['time_refiner'] = resume_checkpoint.get('time_refiner') or {'channels': 16, 'max_strength': 1.5}
    if args.refiner_input_scale is not None:
        initial_config['time_refiner'] = {**initial_config['time_refiner'], 'input_scale': args.refiner_input_scale}
    if args.time_refiner_history is not None:
        initial_config['time_refiner'] = {**initial_config['time_refiner'], 'history_frames': args.time_refiner_history}
    if args.time_refiner_bound_history_decay is not None:
        initial_config['time_refiner'] = {**initial_config['time_refiner'], 'bound_history_decay': args.time_refiner_bound_history_decay}
    if args.time_refiner_channels is not None:
        initial_config['time_refiner'] = {**initial_config['time_refiner'], 'channels': args.time_refiner_channels}
    if args.time_refiner_localized_gate:
        initial_config['time_refiner'] = {**initial_config['time_refiner'], 'localized_gate': True}
    if args.time_refiner_auxiliary_context:
        initial_config['time_refiner'] = {**initial_config['time_refiner'], 'auxiliary_context': True}
    if args.time_refiner_wide_sample_context:
        initial_config['time_refiner'] = {**initial_config['time_refiner'], 'wide_sample_context': True}
    if args.time_refiner_onset_feature_context:
        initial_config['time_refiner'] = {**initial_config['time_refiner'], 'onset_feature_context': True}
    if args.time_refiner_onset_feature_gain is not None:
        initial_config['time_refiner'] = {**initial_config['time_refiner'], 'onset_feature_gain': args.time_refiner_onset_feature_gain}
    if args.time_refiner_auxiliary_context_gain is not None:
        initial_config['time_refiner'] = {**initial_config['time_refiner'], 'auxiliary_context_gain': args.time_refiner_auxiliary_context_gain}
    if args.refiner_feature_max_gain is not None:
        initial_config['time_refiner'] = {**initial_config['time_refiner'], 'refiner_feature_max_gain': args.refiner_feature_max_gain}
    if args.independent_detector:
        initial_config['time_refiner'] = {**initial_config['time_refiner'], 'independent_detector': True}
    if args.spectral_detector:
        initial_config['time_refiner']={**initial_config['time_refiner'],'spectral_detector':{'temporal_context':not args.detector_reset_each_frame}}
    if args.spectral_correction:
        initial_config['time_refiner']={**initial_config['time_refiner'],'spectral_correction':True}
    if args.phase_carrier_correction:
        if (resume_checkpoint.get('time_refiner') or {}).get('spectral_correction') and not (resume_checkpoint.get('time_refiner') or {}).get('phase_carrier_correction'):
            raise ValueError('A new carrier decoder must start from a neutral sample correction checkpoint')
        initial_config['time_refiner']={**initial_config['time_refiner'],'phase_carrier_correction':True}
model = create_conditioned_model(config, initial_config).cuda().train()
resume_state = resume_checkpoint['model']
if args.spectral_correction and not (resume_checkpoint.get('time_refiner') or {}).get('spectral_correction'):
    prior_refiner=any(k.startswith('refiner.') for k in resume_state)
    if prior_refiner and (any(k not in resume_state for k in ['refiner.4.weight','refiner.4.bias']) or any(torch.count_nonzero(resume_state[k]) for k in ['refiner.4.weight','refiner.4.bias'])):
        raise ValueError('A new spectral decoder may only replace a neutral, untrained correction head')
    resume_state={k:v for k,v in resume_state.items() if not k.startswith('refiner.')}
if args.independent_detector and not args.spectral_detector and not (resume_checkpoint.get('time_refiner') or {}).get('independent_detector'):
    from time_refiner_model import split_pretrained_localizer
    resume_state = split_pretrained_localizer(resume_state)
loaded = model.load_state_dict(resume_state, strict=False)
fixed_time_buffers = {'ifft_basis', 'fft_basis', 'correction_support'} if args.conditioning == 'time-refiner' else set()
fresh_spectral_detector=args.spectral_detector and not (resume_checkpoint.get('time_refiner') or {}).get('spectral_detector')
if loaded.unexpected_keys or any(not name.startswith('refiner.') and name not in fixed_time_buffers and not(fresh_spectral_detector and name.startswith('detector.')) for name in loaded.missing_keys):
    raise ValueError('Unexpected resume architecture mismatch')
if loaded.missing_keys and args.conditioning not in {'transient-refiner', 'time-refiner'}:
    raise ValueError('Resume is missing model state')
apply_feature_config(model, resume_checkpoint)
if args.feature_target is not None:
    model.feature_target = args.feature_target
if args.feature_max_gain is not None:
    model.feature_max_gain = args.feature_max_gain
if args.trainable == 'mask-head':
    for name, parameter in model.named_parameters():
        parameter.requires_grad_(name.startswith('mask_head.'))
elif args.trainable == 'decoder':
    for name, parameter in model.named_parameters():
        parameter.requires_grad_(name.startswith(('decoder', 'mask_head.')))
elif args.trainable == 'refiner':
    if args.conditioning not in {'transient-refiner', 'time-refiner'}:
        parser.error('--trainable refiner requires a refiner conditioning mode')
    if getattr(model, 'activation_floor', 0):
        parser.error('Post-training activity floors are not trainable neutral refiners')
    for name, parameter in model.named_parameters():
        parameter.requires_grad_(name.startswith('refiner.'))
elif args.trainable == 'correction-head':
    from time_refiner_model import freeze_localizer_train_correction_head
    freeze_localizer_train_correction_head(model)
elif args.trainable=='detector':
    if not hasattr(model,'detector'):raise ValueError('Model has no independent detector')
    for name,parameter in model.named_parameters():parameter.requires_grad_(name.startswith('detector.'))
trainable_count = sum(p.numel() for p in model.parameters() if p.requires_grad)
if args.objective in {'component-smear','component-detector'}:
    model.eval();getattr(model,args.trainable).train()
print(json.dumps({'trainable': args.trainable, 'trainableParameters': trainable_count}), flush=True)
teacher.cuda()
for parameter in teacher.parameters():
    parameter.requires_grad_(False)
preserve, synth = None, None
if args.objective in {'wave-tail', 'paired-teacher', 'relative-quality', 'smear-quality', 'smear-direct'}:
    previous_checkpoint = torch.load(args.preserve_checkpoint, map_location='cpu', weights_only=True)
    preserve = create_conditioned_model(config, previous_checkpoint).cuda().eval()
    apply_feature_config(preserve, previous_checkpoint)
    preserve.load_state_dict(previous_checkpoint['model'])
    for parameter in preserve.parameters():
        parameter.requires_grad_(False)
    synth = FineSynthesis().cuda()
elif args.objective in {'component-smear','component-detector'}:
    synth = FineSynthesis().cuda()
optimizer = torch.optim.AdamW(model.parameters(), lr=args.learning_rate, weight_decay=0)
window, fine_window = torch.hann_window(960, device='cuda'), torch.hann_window(480, device='cuda')
length, batch_size = int(48000 * args.segment_seconds), 4
mouse_groups = [index for index, kind in enumerate(noise_labels) if kind in {'mouse_click', 'user_mouse', 'additional_mouse'}]
mechanical_groups = {index for index, kind in enumerate(noise_labels) if kind != 'general'}
event_ratio_stats = {'events': 0, 'voicedEvents': 0, 'silentEvents': 0, 'cropsWithoutEvents': 0, 'maxRatioErrorDB': 0.}
if args.component_known_events:event_ratio_stats['knownEventsOmittedByRedetection']=0
noise_events = {}
if args.augmentation_profile != 'balanced':
    for group in noise_groups:
        for audio in group:
            noise_events[id(audio)] = np.flatnonzero(abs(audio) > max(float(np.max(abs(audio))) * .2, 1e-5))

def excerpt(wave, include_event=False):
    maximum = max(0, len(wave) - length)
    events = noise_events.get(id(wave)) if include_event else None
    if events is not None and len(events):
        event = int(events[int(rng.integers(len(events)))])
        at = int(np.clip(event - int(rng.integers(480, length - 480)), 0, maximum))
    else:
        at = int(rng.integers(0, maximum + 1))
    segment = wave[at:at + length].copy()
    return np.pad(segment, (0, max(0, length - len(segment))))

def batch():
    mixtures, targets, levels, desired_targets, click_sources,click_annotations = [], [], [], [], [],[]
    for index in range(batch_size):
        guarded = args.augmentation_profile != 'balanced'
        overlap_clicks = args.augmentation_profile == 'overlap-click-guard'
        weak_clicks = args.augmentation_profile in {'weak-click-guard', 'overlap-click-guard'}
        noisy_example = index % 2 == 1 if guarded else None
        voice = excerpt(speech[int(rng.integers(len(speech)))])
        voice *= float(rng.uniform(.15, .4)) / max(float(np.percentile(abs(voice), 99.9)), 1e-4)
        # Preserve the waveform instead of clipping peaky consonants.
        voice *= min(1., .7 / max(float(np.max(abs(voice))), 1e-6))
        if (not guarded or noisy_example) and rng.random() < (.1 if overlap_clicks else .3 if weak_clicks else .1):
            voice.fill(0)  # Noise-only example; not a whispered speech label.
        elif rng.random() < (.2 if overlap_clicks else .45):
            start = int(rng.integers(4800, length - 15000))
            end = min(length - 480, start + int(rng.integers(4800, 14000)))
            voice[start:end] = 0
            ramp = np.linspace(0, 1, 480, dtype='float32')
            voice[start - 480:start] *= ramp[::-1]
            voice[end:end + 480] *= ramp
        noise = np.zeros(length, 'float32')
        click_source = np.zeros(length,'float32')
        scene_click_events=[]
        desired_voice = voice.copy()
        if not guarded:
            noisy_example = rng.random() > .28
        if noisy_example:
            chosen_group = int(rng.integers(len(noise_groups)))
            if guarded and mouse_groups and rng.random() < (.9 if overlap_clicks else .5):
                chosen_group = mouse_groups[int(rng.integers(len(mouse_groups)))]
            group = noise_groups[chosen_group]
            noise = excerpt(group[int(rng.integers(len(group)))], include_event=guarded)
            if weak_clicks:
                # Sparse impulses occupy less than .2% of a crop. A percentile
                # scale can otherwise amplify nearly every one to the peak cap,
                # depriving the network of quiet-click examples.
                peak = float(10 ** rng.uniform(np.log10(.004), np.log10(.20)))
                noise *= peak / max(float(np.max(abs(noise))), 1e-5)
            else:
                noise *= float(rng.uniform(.02, .12)) / max(float(np.percentile(abs(noise), 99.8)), 1e-5)
                noise *= min(1., .25 / max(float(np.max(abs(noise))), 1e-6))
            if args.event_ratio_db and chosen_group in mechanical_groups:
                noise, ratios = scale_event_ratios(noise, voice, rng, *args.event_ratio_db)
                if args.component_known_events:
                    scene_click_events=[(r['start'],r['end']) for r in ratios]
                    redetected=event_regions(noise)
                    event_ratio_stats['knownEventsOmittedByRedetection']+=sum(not any(a<=r['peakAt']<b for a,b in redetected) for r in ratios)
                event_ratio_stats['events'] += len(ratios)
                event_ratio_stats['cropsWithoutEvents'] += not bool(ratios)
                for ratio in ratios:
                    event_ratio_stats['voicedEvents' if ratio['voiced'] else 'silentEvents'] += 1
                    if ratio['voiced']:
                        event_ratio_stats['maxRatioErrorDB'] = max(event_ratio_stats['maxRatioErrorDB'], abs(ratio['requestedDB']-ratio['attainedDB']))
            if args.objective in {'smear-quality','smear-direct'} and chosen_group in mechanical_groups:
                desired_voice, _ = hann_click_target(noise, voice)
            if args.objective in {'component-smear','component-detector'} and chosen_group in mechanical_groups:
                click_source = noise.copy()
            if rng.random() < .2:
                white = rng.normal(0, 1, length).astype('float32')
                low = np.convolve(white, np.ones(32, 'float32') / 32, mode='same')
                noise += low * float(rng.uniform(.002, .01)) / max(float(np.std(low)), 1e-6)
        # Apply any overload reduction to both sources, retaining their ratio.
        if args.event_ratio_db:
            safe_gain = min(1., .95/max(float(np.max(abs(voice+noise))), 1e-8))
            voice, noise, desired_voice = voice*safe_gain, noise*safe_gain, desired_voice*safe_gain
            click_source = click_source*safe_gain
        attenuation = [0., 0., float(rng.uniform(12, 24)), float(rng.uniform(24, 38))][index]
        level = 10 ** (-attenuation / 20)
        mixtures.append((voice + noise) * level)
        targets.append(voice * level)
        desired_targets.append(desired_voice * level)
        click_sources.append(click_source*level)
        click_annotations.append(scene_click_events)
        levels.append(level)
    return (torch.tensor(np.array(mixtures), device='cuda'), torch.tensor(np.array(targets), device='cuda'),
            torch.tensor(levels, device='cuda'), torch.tensor(np.array(desired_targets), device='cuda'),
            torch.tensor(np.array(click_sources),device='cuda'),click_annotations)

def grids(wave):
    long = stft(wave, 1024, 480, 960, window)
    frames = long.shape[1]
    fine = stft(wave, 512, 240, 480, fine_window)[:, 1:2 * frames + 1]
    return long, fine.reshape(wave.shape[0], frames, 2, 257, 2), fine

started, history = time.monotonic(), []
for step in range(1, args.steps + 1):
    mixture, target, levels, desired_target, click_source,click_annotations = batch()
    long, fine, raw = grids(mixture)
    target_long, target_fine, reference = grids(target)
    hidden, previous = model.initial_state(batch_size, 'cuda')
    enhanced = model(long, hidden, previous, fine_spectrum=fine)[0]
    with torch.no_grad():
        old = teacher(long, hidden[..., :config.hidden_size].contiguous(), previous, fine_spectrum=fine)[0]
    voice = reference.square().sum(-1)
    corruption = (raw - reference).square().sum(-1)
    raw_energy = raw.square().mean((1, 2, 3))
    scale = torch.maximum(reference.square().mean((1, 2, 3)), raw_energy * .05).clamp_min(1e-10)
    dominance = corruption / (corruption + voice + scale[:, None, None] * .001)
    weights = 1 + 6 * dominance
    error = (enhanced - reference).square().sum(-1)
    teacher_error = (old - reference).square().sum(-1)
    supervised = ((error * weights).mean((1, 2)) / scale).mean()
    # Charge for local regressions against the old model, rather than imitating
    # every old mask. Improvements remain free to move away from the teacher.
    local_regression = (error.mean(-1) - teacher_error.mean(-1)).clamp_min(0)
    if args.regression_scope == 'frame':
        frame_scale = torch.maximum(voice.mean(-1), raw.square().sum(-1).mean(-1) * .05)
        frame_scale = torch.maximum(frame_scale, scale[:, None] * .001)
        regression = (local_regression / frame_scale).mean()
    else:
        regression = (local_regression.mean(1) / scale).mean()
    frame_voice = voice.mean(-1)
    pause = frame_voice < frame_voice.amax(1, keepdim=True).clamp_min(1e-12) * .001
    frame_noise = corruption.mean(-1)
    noisy_pause = pause & (frame_noise > raw_energy[:, None] * .001)
    pause_error = enhanced.square().sum(-1).mean(-1) / (frame_noise + scale[:, None] * .01)
    pause_loss = (pause_error * noisy_pause).sum() / noisy_pause.sum().clamp_min(1)
    # Phase-sensitive signed log term protects weak voice bins at every level.
    unit = raw / raw.square().sum(-1, keepdim=True).sqrt().clamp_min(1e-8)
    normalization = scale.sqrt()[:, None, None]
    def projected(value):
        projection = (value * unit).sum(-1) / normalization
        return projection.sign() * torch.log1p(projection.abs())
    phase_log = (projected(enhanced) - projected(reference)).abs().mean()
    extra_metrics = {}
    if args.objective in {'component-smear','component-detector'}:
        _,_,click_reference=grids(click_source)
        # This trainer uses center=False STFT and drops the first fine frame.
        # The synthesized training crop therefore begins at source sample 240,
        # independently of the 304-sample delay of the streaming client cache.
        wave_length=(raw.shape[1]-1)*240+512
        known_events=[[(max(0,a-240),min(wave_length,b-240)) for a,b in row if min(wave_length,b-240)>max(0,a-240)] for row in click_annotations] if args.component_known_events else None
        loss,extra_metrics=component_smear_loss(synth,enhanced,model.base_enhanced.detach(),raw,reference,click_reference,levels,
             localizer=model.local_click_logits if model.localized_gate else None,
             localizer_labels=args.component_localizer_labels,
             event_normalization=args.component_event_normalization,detector_only=args.objective=='component-detector',
             known_events=known_events,attack_weight=args.component_attack_weight,
             warmup=max(512,getattr(model,'history_frames',2)*240))
    elif args.objective == 'click-localization':
        loss, extra_metrics = click_localization_loss(model.local_click_logits, raw, reference, model.ifft_basis, levels,
                                                       history_frames=model.history_frames)
    elif args.objective == 'paired-teacher':
        with torch.no_grad():
            hp, pp = preserve.initial_state(batch_size, 'cuda')
            desired = preserve(target_long, hp, pp, fine_spectrum=target_fine)[0]
            preserved = None
            if args.paired_preserve_weight:
                hp, pp = preserve.initial_state(batch_size, 'cuda')
                preserved = preserve(long, hp, pp, fine_spectrum=fine)[0]
        loss, extra_metrics = paired_teacher_loss(synth, enhanced, desired, raw, reference, levels,
                                                 warmup_samples=max(512, getattr(model, 'history_frames', 2)*240),
                                                 preserved=preserved, preserve_weight=args.paired_preserve_weight,
                                                 preserve_normalization=args.paired_preserve_normalization)
    elif args.objective == 'smear-direct':
        _, _, desired_reference = grids(desired_target)
        loss, extra_metrics = smear_direct_loss(synth,enhanced,reference,desired_reference,raw,levels,
                                               warmup_samples=max(512,getattr(model,'history_frames',2)*240))
    elif args.objective == 'smear-quality':
        _, _, desired_reference = grids(desired_target)
        with torch.no_grad():
            hp, pp = preserve.initial_state(batch_size, 'cuda')
            preserved = preserve(long, hp, pp, fine_spectrum=fine)[0]
        loss, extra_metrics = smear_quality_loss(synth, enhanced, reference, desired_reference, raw, old, preserved, levels,
                                                regression_weight=args.regression_weight,
                                                warmup_samples=max(512, getattr(model, 'history_frames', 2)*240))
    elif args.objective == 'relative-quality':
        with torch.no_grad():
            hp, pp = preserve.initial_state(batch_size, 'cuda')
            preserved = preserve(long, hp, pp, fine_spectrum=fine)[0]
        loss, extra_metrics = relative_quality_loss(synth, enhanced, reference, raw, old, preserved, levels,
                                                    regression_weight=args.regression_weight,
                                                    warmup_samples=max(512, getattr(model, 'history_frames', 2)*240),
                                                    focus=args.quality_focus)
        if args.localization_weight:
            localization, localization_metrics = click_localization_loss(model.local_click_logits, raw, reference,
                                                                          model.ifft_basis, levels,
                                                                          history_frames=model.history_frames)
            loss = loss + args.localization_weight*localization
            extra_metrics.update(localization_metrics)
    elif args.objective == 'wave-tail':
        with torch.no_grad():
            hp, pp = preserve.initial_state(batch_size, 'cuda')
            preserved = preserve(long, hp, pp, fine_spectrum=fine)[0]
        wave_loss, extra_metrics = wave_tail_loss(synth, enhanced, reference, raw, old, preserved, levels,
                                                 component_weight=args.component_weight,
                                                 regression_weight=args.regression_weight)
        loss = .2 * supervised + .15 * phase_log + wave_loss
        if args.relative_component_weight:
            relative, relative_metrics = relative_component_loss(
                synth, enhanced, reference, raw, old, preserved, levels,
                voice_weight=args.relative_voice_weight)
            loss = loss + args.relative_component_weight * relative
            extra_metrics.update(relative_metrics)
        if args.transient_wave_weight:
            transient, transient_metrics = transient_wave_loss(synth, enhanced, reference, raw, old, preserved, levels)
            loss = loss + args.transient_wave_weight * transient
            extra_metrics.update(transient_metrics)
        if args.click_projection_weight:
            projected_click, projection_metrics = click_projection_loss(synth, enhanced, reference, raw, old, preserved, levels)
            loss = loss + args.click_projection_weight * projected_click
            extra_metrics.update(projection_metrics)
        if args.bin_guard_weight:
            guard, guard_metrics = bin_guard_loss(enhanced, reference, raw, old, preserved)
            loss = loss + args.bin_guard_weight * guard
            extra_metrics.update(guard_metrics)
    else:
        loss = supervised + args.regression_weight * regression + 2 * pause_loss + .5 * phase_log
    if not torch.isfinite(loss):
        raise RuntimeError('Nonfinite balanced training loss')
    optimizer.zero_grad(set_to_none=True)
    loss.backward()
    torch.nn.utils.clip_grad_norm_(model.parameters(), 1., error_if_nonfinite=True)
    optimizer.step()
    if step % 200 == 0:
        row = {'step': step, 'loss': float(loss.detach()), 'regression': float(regression.detach()),
               'pause': float(pause_loss.detach()), 'seconds': time.monotonic() - started}
        row.update({key: float(value) for key, value in extra_metrics.items()})
        history.append(row)
        print(json.dumps(row), flush=True)
    if (step in {min(2000, args.steps), min(4000, args.steps), args.steps}
            or (args.checkpoint_every and step % args.checkpoint_every == 0)):
        checkpoint_path = out / f'balanced-{step}.pt'
        checkpoint_temp = checkpoint_path.with_suffix('.pt.tmp')
        torch.save({'model_config': config.to_dict(), 'model': {k: v.detach().cpu() for k, v in model.state_dict().items()},
                    'step': step, 'parent': args.checkpoint, 'resume': args.resume,
                    'feature_gain': {'target': model.feature_target, 'max': model.feature_max_gain}, 'conditioning': args.conditioning,
                    'transient_refiner': getattr(model, 'refiner_config', None),
                    'time_refiner': getattr(model, 'time_refiner_config', None),
                    'regression_scope': args.regression_scope, 'regression_weight': args.regression_weight,
                    'objective': args.objective, 'preserve_checkpoint': args.preserve_checkpoint,
                    'quality_focus': args.quality_focus,
                    'event_ratio_db': args.event_ratio_db, 'event_ratio_stats': event_ratio_stats.copy(),
                    'paired_preserve_weight': args.paired_preserve_weight,
                    'paired_preserve_normalization': args.paired_preserve_normalization,
                    'learning_rate': args.learning_rate, 'seed': seed,
                    'segment_seconds': args.segment_seconds,
                    'component_weight': args.component_weight,
                    'component_attack_weight':args.component_attack_weight,
                    'component_localizer_labels': args.component_localizer_labels,
                    'component_event_normalization':args.component_event_normalization,
                    'component_known_events':args.component_known_events,
                    'relative_component_weight': args.relative_component_weight,
                    'relative_voice_weight': args.relative_voice_weight,
                    'transient_wave_weight': args.transient_wave_weight,
                    'click_projection_weight': args.click_projection_weight,
                    'bin_guard_weight': args.bin_guard_weight,
                    'augmentation_profile': args.augmentation_profile,
                    'localization_weight': args.localization_weight,
                    'checkpoint_every': args.checkpoint_every,
                    'trainable': args.trainable,
                    'trainable_parameters': trainable_count,
                    'profile': 'balanced-all-levels', 'production_candidate': False},
                   checkpoint_temp)
        checkpoint_temp.replace(checkpoint_path)
        if getattr(model, 'future_frames', 0):
            print(json.dumps({'step':step,'onnxExported':False,'offlineFutureFineFrames':model.future_frames}), flush=True)
            continue
        model.cpu().eval()
        h, p = model.initial_state(1)
        torch.onnx.export(SubframeExport(model, None), (torch.randn(1, 1, 513, 2), h, p, torch.randn(1, 1, 2, 257, 2)),
            str(out / f'balanced-{step}.onnx'), input_names=['spectrum', 'hidden', 'previous_log_magnitude', 'fine_spectrum'],
            output_names=['enhanced', 'hidden_out', 'log_magnitude_out', 'auxiliary_logits'], opset_version=18, dynamo=False)
        onnx.checker.check_model(onnx.load(out / f'balanced-{step}.onnx'))
        model.cuda().train()
        if args.objective in {'component-smear','component-detector'}:
            model.eval();getattr(model,args.trainable).train()
(out / 'training-result.json').write_text(json.dumps({'steps': args.steps, 'history': history,
    'seconds': time.monotonic() - started, 'parentParity': parity, 'parent': args.checkpoint,
    'resume': args.resume, 'conditioning': args.conditioning, 'regression_scope': args.regression_scope,
    'regression_weight': args.regression_weight, 'production_candidate': False,
    'objective': args.objective, 'preserve_checkpoint': args.preserve_checkpoint, 'learning_rate': args.learning_rate,
    'component_localizer_labels': args.component_localizer_labels,
    'component_event_normalization':args.component_event_normalization,
    'component_known_events':args.component_known_events,
    'quality_focus': args.quality_focus,
    'event_ratio_db': args.event_ratio_db, 'event_ratio_stats': event_ratio_stats,
    'paired_preserve_weight': args.paired_preserve_weight,
    'paired_preserve_normalization': args.paired_preserve_normalization,
    'segment_seconds': args.segment_seconds,
    'component_weight': args.component_weight,
    'component_attack_weight':args.component_attack_weight,
    'relative_component_weight': args.relative_component_weight,
    'relative_voice_weight': args.relative_voice_weight,
    'transient_wave_weight': args.transient_wave_weight,
    'click_projection_weight': args.click_projection_weight,
    'bin_guard_weight': args.bin_guard_weight,
    'augmentation_profile': args.augmentation_profile,
    'localization_weight': args.localization_weight,
    'checkpoint_every': args.checkpoint_every,
    'trainable': args.trainable,
    'trainable_parameters': trainable_count,
    'feature_gain': {'target': model.feature_target, 'max': model.feature_max_gain},
    'transient_refiner': getattr(model, 'refiner_config', None),
    'time_refiner': getattr(model, 'time_refiner_config', None),
    'cleanSources': len(speech), 'noiseSources': len(noise_paths)}, indent=2), encoding='utf8')
