"""Expanded-source sampling and resumable long training, isolated from the app."""
import argparse
import collections
import copy
import hashlib
import json
import math
from pathlib import Path
import time

import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F

from erb_core_model import ErbCoreCRN
from erb_recipe_losses import asymmetric_spectral, si_sdr_loss, speech_si_loss, speech_level, zero_energy
from click_peak_loss import fine_synthesize


def sha(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def save_json(path, value):
    temporary = path.with_suffix(path.suffix + '.new')
    temporary.write_text(json.dumps(value, indent=2), encoding='utf-8')
    temporary.replace(path)


def make_model(plan):
    kind = plan.get('modelKind', 'erb-core')
    if kind == 'erb-phase-context':
        from erb_phase_context_model import ErbPhaseContextCRN
        model = ErbPhaseContextCRN()
    else:
        assert kind == 'erb-core'
        model = ErbCoreCRN()
    if plan.get('phaseAdapterOnly'):
        assert kind == 'erb-phase-context'
        for parameter in model.parameters():
            parameter.requires_grad_(False)
        for parameter in model.fine_head.phase.parameters():
            parameter.requires_grad_(True)
    return model


class Sampler:
    def __init__(self, sources, seed, seconds=4, speaker_sampling='uniform',
                 noise_peak_db_range=(-48, -18)):
        self.rng = np.random.default_rng(seed)
        self.length = round(seconds * 48000)
        self.speech = sources['speech']
        self.noise = sources['noise']
        self.disabled = set(sources.get('disabledSha256', []))
        self.speakers = collections.defaultdict(list)
        self.families = collections.defaultdict(lambda: collections.defaultdict(list))
        for i, r in enumerate(self.speech):
            if r['sha256'] in self.disabled:
                continue
            self.speakers[r['speaker']].append(i)
        for i, r in enumerate(self.noise):
            if r['sha256'] in self.disabled:
                continue
            self.families[r['kind']][r['family']].append(i)
        self.speaker_keys = sorted(self.speakers)
        assert speaker_sampling in ['uniform', 'sqrt-duration']
        self.speaker_probabilities = None
        if speaker_sampling == 'sqrt-duration':
            durations = np.array([sum(self.speech[i]['seconds'] for i in self.speakers[k])
                                  for k in self.speaker_keys], dtype='float64')
            assert np.all(durations > 0)
            weights = np.sqrt(durations)
            self.speaker_probabilities = weights / weights.sum()
        assert len(noise_peak_db_range) == 2 and noise_peak_db_range[0] < noise_peak_db_range[1]
        self.noise_peak_db_range = tuple(noise_peak_db_range)
        self.family_keys = {k: sorted(v) for k, v in self.families.items()}
        self.cache = collections.OrderedDict()
        self.verified = set()
        self.seen_speech = set()
        self.seen_noise = set()
        self.stats = dict(mixtures=0, anchored=0, joinedUtterances=0,
                          clippingPrevented=0, kinds=dict(mouse=0, keyboard=0, general=0))

    def waveform(self, row):
        key = row['sha256']
        if key not in self.cache:
            assert Path(row['path']).stat().st_size == row['bytes']
            if key not in self.verified:
                assert sha(row['path']) == key, 'Training source changed: ' + row['path']
                self.verified.add(key)
            wave, rate = sf.read(row['path'], dtype='float32', always_2d=True)
            assert rate == row['sampleRate'] and rate in [44100, 48000] and len(wave) > 0
            wave = wave.mean(1)
            if rate == 44100:
                # A conversion for the training clock does not create missing
                # bandwidth or turn a44.1kHz source into a native48kHz recording.
                try:
                    from scipy.signal import resample_poly
                except ModuleNotFoundError:
                    import sys
                    optional = Path('E:/TarnVeil_GTCRN_Training/optional-runtime/scipy-1.16.3')
                    assert (optional / 'scipy').is_dir(), 'Missing isolated resampling runtime'
                    sys.path.insert(0, str(optional))
                    from scipy.signal import resample_poly
                wave = resample_poly(wave, 160, 147).astype('float32')
            assert np.isfinite(wave).all() and np.max(np.abs(wave)) > 1e-9
            self.cache[key] = wave
            if len(self.cache) > 64:
                self.cache.popitem(last=False)
        self.cache.move_to_end(key)
        return self.cache[key]

    def speech_clip(self, quiet):
        speaker = str(self.rng.choice(self.speaker_keys) if self.speaker_probabilities is None else
                      self.rng.choice(self.speaker_keys, p=self.speaker_probabilities))
        dataset = self.speech[self.speakers[speaker][0]].get('dataset', 'unspecified')
        counts = self.stats.setdefault('speechDatasetChoices', {})
        counts[dataset] = counts.get(dataset, 0) + 1
        result = np.zeros(self.length, dtype='float32')
        at = 0
        # Same-speaker utterances are joined only where recordings are shorter
        # than the training context. These joins are counted, not called natural
        # four-second conversations. No GRU reset occurs at the joins.
        for part in range(8):
            i = int(self.rng.choice(self.speakers[speaker]))
            self.seen_speech.add(i)
            source = self.waveform(self.speech[i])
            left = self.length - at
            start = int(self.rng.integers(max(1, len(source) - left + 1)))
            n = min(left, len(source) - start)
            result[at:at + n] = source[start:start + n]
            at += n
            if at >= self.length:
                break
            self.stats['joinedUtterances'] += 1
            at = min(self.length, at + int(self.rng.integers(2400, 12000)))
        rms = float(np.sqrt(np.mean(result.astype('float64') ** 2)))
        assert rms > 1e-8
        level = float(self.rng.uniform(-48, -36) if quiet else self.rng.uniform(-30, -18))
        result *= 10 ** (level / 20) / rms
        peak = float(np.max(np.abs(result)))
        if peak > .8:
            result *= .8 / peak
        return result

    def pair(self, quiet):
        speech = self.speech_clip(quiet)
        kind = str(self.rng.choice(['mouse', 'keyboard', 'general'], p=[.45, .40, .15]))
        family = str(self.rng.choice(self.family_keys[kind]))
        i = int(self.rng.choice(self.families[kind][family]))
        self.seen_noise.add(i)
        source = self.waveform(self.noise[i])
        noise = np.zeros(self.length, dtype='float32')
        if kind != 'general' and self.rng.random() < .75:
            # Pick a real event; never turn an event-free background excerpt
            # into an artificial click by aggressive peak normalization.
            peaks = np.flatnonzero(np.abs(source) > np.max(np.abs(source)) * .2)
            peak = int(self.rng.choice(peaks))
            frame_energy = np.mean(speech[:self.length // 480 * 480].reshape(-1, 480) ** 2, axis=1)
            active = np.flatnonzero(frame_energy > max(float(frame_energy.max()) * .1, 1e-12))
            at = int(self.rng.choice(active)) * 480 + 240
            start = max(0, peak - at)
            destination = max(0, at - peak)
            count = min(len(source) - start, self.length - destination)
            noise[destination:destination + count] = source[start:start + count]
            self.stats['anchored'] += 1
        else:
            start = int(self.rng.integers(max(1, len(source) - self.length + 1)))
            count = min(self.length, len(source) - start)
            noise[:count] = source[start:start + count]
        peak = float(np.max(np.abs(noise)))
        if peak < max(1e-9, float(np.max(np.abs(source))) * .05):
            peak_at = int(np.argmax(np.abs(source)))
            start = max(0, min(max(0, len(source) - self.length), peak_at - self.length // 2))
            count = min(self.length, len(source) - start)
            noise[:] = 0
            noise[:count] = source[start:start + count]
            peak = float(np.max(np.abs(noise)))
        assert peak > 1e-9
        voice_rms = float(np.sqrt(np.mean(speech.astype('float64') ** 2)))
        if self.rng.random() < .5:
            requested = 10 ** (float(self.rng.uniform(*self.noise_peak_db_range)) / 20)
        else:
            requested = voice_rms * 10 ** (float(self.rng.uniform(-6, 12)) / 20)
        noise *= min(.25, requested) / peak
        maximum = float(np.max(np.abs(speech + noise)))
        if maximum >= .98:
            speech *= .97 / maximum
            noise *= .97 / maximum
            self.stats['clippingPrevented'] += 1
        self.stats['mixtures'] += 1
        self.stats['kinds'][kind] += 1
        return speech, noise, kind

    def batch(self, groups=1):
        pairs = [self.pair(i % 2 == 1) for i in range(4 * groups)]
        speech = np.stack([p[0] for p in pairs])
        noise = np.stack([p[1] for p in pairs])
        controls = np.arange(groups) * 4 + self.rng.integers(0, 2, size=groups)
        x = np.concatenate([speech + noise, speech[controls], noise[controls]])
        target = np.concatenate([speech, speech[controls], np.zeros_like(noise[controls])])
        event = np.zeros_like(noise)
        for i, (_, n, kind) in enumerate(pairs):
            if kind != 'general':
                block = np.max(np.abs(n.reshape(-1, 480)), axis=1)
                selected = block > max(float(block.max()) * .15, 1e-9)
                selected = np.convolve(selected.astype('float32'), np.ones(3), mode='same') > 0
                event[i] = np.repeat(selected, 480)
        return x.astype('float32'), target.astype('float32'), noise, event

    def state(self):
        return dict(rng=copy.deepcopy(self.rng.bit_generator.state),
            seenSpeech=sorted(self.seen_speech), seenNoise=sorted(self.seen_noise),
            stats=copy.deepcopy(self.stats))

    def restore(self, state):
        self.rng.bit_generator.state = state['rng']
        self.seen_speech = set(state['seenSpeech'])
        self.seen_noise = set(state['seenNoise'])
        self.stats = copy.deepcopy(state['stats'])


def spectrum(wave, window):
    return torch.view_as_real(torch.stft(F.pad(wave, (304, 480)), 512, 240,
        480, window, center=False, return_complex=True).transpose(1, 2))


def compact_history(value):
    if isinstance(value, torch.Tensor):
        return value.detach().clone()
    if isinstance(value, dict):
        return {key: compact_history(item) for key, item in value.items()}
    if value is None:
        return None
    raise TypeError('Unexpected recurrent history type')


def context_prediction(model, batch, device, precision='float32', context=None):
    x, target, noise, event = [torch.as_tensor(v, device=device) for v in batch]
    window = torch.hann_window(480, device=device)
    prefix = 0 if context is None else int(context['samples'])
    assert prefix >= 0 and prefix % 240 == 0
    if prefix:
        kind = context['kind']
        preceding = x.new_zeros(x.shape[0], prefix)
        clean_preceding = torch.zeros_like(preceding)
        if kind == 'noise':
            selected = noise[torch.arange(len(x), device=device) % len(noise)]
            selected = selected.repeat(1, (prefix + selected.shape[-1] - 1) // selected.shape[-1])[:, :prefix]
            scale = 10 ** (float(context['noisePeakDbfs']) / 20)
            preceding = selected / selected.abs().amax(-1, keepdim=True).clamp_min(1e-10) * scale
        elif kind == 'speech':
            previous_x, previous_target = [torch.as_tensor(v, device=device) for v in context['previousBatch'][:2]]
            n = min(prefix, previous_x.shape[-1])
            preceding[:, -n:] = previous_x[:, -n:]
            clean_preceding[:, -n:] = previous_target[:, -n:]
        else:
            assert kind == 'zero'
        full_x = torch.cat([preceding, x], -1)
        full_target = torch.cat([clean_preceding, target], -1)
        full_raw, full_truth = spectrum(full_x, window), spectrum(full_target, window)
        frames = prefix // 240
        # Truncated history: warm every recurrent/feature/convolution state on
        # actual earlier frames. Do not backpropagate through the pre-roll.
        with torch.no_grad(), torch.autocast(device_type=device.type, dtype=torch.bfloat16,
                                            enabled=precision == 'bfloat16'):
            discarded, state = model(full_raw[:, :frames])
            state = compact_history(state)
            del discarded
        raw, truth = full_raw[:, frames:], full_truth[:, frames:]
    else:
        raw, truth = spectrum(x, window), spectrum(target, window)
        state = None
    with torch.autocast(device_type=device.type, dtype=torch.bfloat16, enabled=precision == 'bfloat16'):
        output = model(raw, state)[0]
    output = output.float()
    # A preceding frame ends32samples before the first requested PCM sample
    # after the fixed304alignment. Current+future suffix frames alone supply its
    # overlap-add,so synthesizing discarded pre-roll cannot affect this slice.
    wave = fine_synthesize(output)[:, 304:304 + x.shape[-1]]
    return wave, output, truth, raw, (x, target, noise, event)


def event_waveform_loss(error, noise, reference, event, kind='speech-scaled'):
    numerator = (error.square() * event).sum(-1)
    if kind == 'speech-scaled':
        denominator = ((noise.square() + .1 * reference.square()) * event).sum(-1).clamp_min(1e-10)
        return (numerator / denominator).mean()
    assert kind == 'noise-normalized'
    denominator = (noise.square() * event).sum(-1).clamp_min(1e-12)
    return torch.log1p(numerator / denominator).mean()


def objective(model, batch, device, precision='float32', context=None, event_loss_kind='speech-scaled',si_clean_weight=1.):
    wave, output, truth, raw, tensors = context_prediction(model, batch, device, precision, context)
    x, target, noise, event = tensors
    groups = x.shape[0] // 6
    assert x.shape[0] == 6 * groups
    mix_count, speech_count = 4 * groups, 5 * groups
    assert wave.shape == target.shape
    si = speech_si_loss(wave[:speech_count], target[:speech_count],mix_count,si_clean_weight)
    asym = asymmetric_spectral(output[:speech_count], truth[:speech_count], raw[:speech_count], 5.)
    silence = zero_energy(wave[speech_count:], x[speech_count:])
    level = speech_level(wave[:speech_count], target[:speech_count])
    error = wave - target
    absolute = torch.log1p(error[:speech_count].square().sum(-1) /
        target[:speech_count].square().sum(-1).clamp_min(1e-10)).mean()
    event_loss = event_waveform_loss(error[:mix_count], noise, target[:mix_count], event, event_loss_kind)
    loss = si + asym + .5 * silence + .1 * level + .25 * absolute + .25 * event_loss
    return loss, torch.stack([si, asym, silence, level, absolute, event_loss]).detach()


def learning_rate(step, total, warmup=500):
    if step <= warmup:
        return .0003 * step / warmup
    progress = (step - warmup) / max(1, total - warmup)
    return .00002 + .5 * (.0003 - .00002) * (1 + math.cos(math.pi * progress))


def checkpoint(path, model, optimizer, sampler, step, plan_sha, history, elapsed):
    value = dict(formatVersion=1, state=model.state_dict(), optimizer=optimizer.state_dict(),
        sampler=sampler.state(), step=step, torchRng=torch.get_rng_state(),
        cudaRng=torch.cuda.get_rng_state_all() if torch.cuda.is_available() else [],
        planSha256=plan_sha, history=history, elapsedSeconds=elapsed,
        boundary='Full optimizer/sampler/RNG state at an optimizer boundary; GRU state resets per training sequence.')
    temporary = path.with_suffix('.pt.new')
    torch.save(value, temporary)
    temporary.replace(path)


def main():
    p = argparse.ArgumentParser()
    p.add_argument('output', type=Path)
    restart = p.add_mutually_exclusive_group()
    restart.add_argument('--resume', type=Path)
    restart.add_argument('--fork-from', type=Path)
    restart.add_argument('--initialize-base', type=Path)
    restart.add_argument('--warm-start', type=Path)
    p.add_argument('--stop-after', type=int)
    args = p.parse_args()
    root = args.output
    plan_path = root / 'plan-before-training.json'
    plan = json.loads(plan_path.read_text())
    assert not (root / 'training-result.json').exists()
    for name, value in plan['sourceSha256'].items():
        assert sha(Path(__file__).parent / name) == value, 'Source changed: ' + name
    assert sha(root / 'training-sources.json') == plan['trainingSourcesSha256']
    sources = json.loads((root / 'training-sources.json').read_text())
    device = torch.device('cuda')
    torch.set_num_threads(2)
    torch.manual_seed(plan['seed'])
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    model = make_model(plan).to(device).train()
    optimizer = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad],
                                 lr=plan.get('constantLearningRate', .0003), weight_decay=0)
    sampler = Sampler(sources, plan['seed'], plan['segmentSeconds'],
        speaker_sampling=plan.get('speakerSampling', 'uniform'),
        noise_peak_db_range=plan.get('noisePeakRangeDbfs', [-48, -18]))
    start, history, previous_elapsed = 0, [], 0
    if args.resume or args.fork_from:
        origin = args.resume or args.fork_from
        state = torch.load(origin, map_location='cpu', weights_only=False)
        if args.fork_from:
            assert sha(origin) == plan['parentCheckpointSha256']
            assert state['planSha256'] == plan['parentPlanSha256']
        else:
            assert state['planSha256'] == sha(plan_path)
        model.load_state_dict(state['state'])
        optimizer.load_state_dict(state['optimizer'])
        sampler.restore(state['sampler'])
        torch.set_rng_state(state['torchRng'])
        torch.cuda.set_rng_state_all(state['cudaRng'])
        start, history, previous_elapsed = state['step'], state['history'], state['elapsedSeconds']
    elif args.warm_start:
        assert not (root / 'checkpoint-last.pt').exists(), 'Use explicit --resume'
        assert sha(args.warm_start) == plan['warmStartCheckpointSha256']
        parent = torch.load(args.warm_start, map_location='cpu', weights_only=False)
        model.load_state_dict(parent['state'], strict=True)
        assert not optimizer.state, 'Warm start requires a fresh optimizer'
        assert all(torch.equal(value, model.state_dict()[name].cpu())
                   for name, value in parent['state'].items())
        save_json(root / 'initialization-run.json', dict(
            warmStartCheckpointSha256=sha(args.warm_start), exactLoadedTensors=True,
            newOptimizer=True, freshSampler=True,
            trainableParameters=sum(p.numel() for p in model.parameters() if p.requires_grad)))
    elif args.initialize_base:
        assert not (root / 'checkpoint-last.pt').exists(), 'Use explicit --resume'
        assert plan['modelKind'] == 'erb-phase-context' and plan['phaseAdapterOnly']
        assert sha(args.initialize_base) == plan['baseCheckpointSha256']
        parent = torch.load(args.initialize_base, map_location='cpu', weights_only=False)
        model.load_base_state(parent['state'])
        assert sum(p.numel() for p in model.parameters() if p.requires_grad) == 146
    else:
        assert not (root / 'checkpoint-last.pt').exists(), 'Use explicit --resume'
    started = time.monotonic()
    total = plan['optimizerSteps']
    stop = min(total, args.stop_after or total)
    print(json.dumps(dict(stage='training', fromOptimizerStep=start,
        targetOptimizerSteps=total, microbatchesPerStep=plan['accumulation'],
        tracksPerMicrobatch=6 * plan['physicalGroups'],
        independentMixturesPerStep=4 * plan['physicalGroups'] * plan['accumulation'],
        segmentSeconds=plan['segmentSeconds'], precision=plan['precision'],
        siCleanWeight=plan.get('siCleanWeight',1.))), flush=True)
    for step in range(start + 1, stop + 1):
        lr = plan.get('constantLearningRate', learning_rate(step, total))
        for group in optimizer.param_groups:
            group['lr'] = lr
        optimizer.zero_grad(set_to_none=True)
        values = torch.zeros(7, device=device)
        contexts = []
        for micro in range(plan['accumulation']):
            batch = sampler.batch(plan['physicalGroups'])
            context = None
            if plan.get('contextTraining'):
                index = step * plan['accumulation'] + micro
                kind = ['cold', 'zero', 'noise', 'zero', 'speech'][index % 5]
                generator = np.random.default_rng(plan['seed'] + index)
                prefix = 0 if kind == 'cold' else int(generator.integers(10, 1201)) * 240
                context = dict(samples=prefix, kind='zero' if kind == 'cold' else kind,
                    noisePeakDbfs=float(generator.uniform(-70, -42)))
                if kind == 'speech':
                    context['previousBatch'] = sampler.batch(plan['physicalGroups'])
                contexts.append(dict(kind=kind, seconds=prefix / 48000))
            loss, parts = objective(model, batch, device, plan['precision'], context,
                                    event_loss_kind=plan.get('eventLossKind', 'speech-scaled'),
                                    si_clean_weight=plan.get('siCleanWeight',1.))
            assert torch.isfinite(loss), (step, 'loss')
            (loss / plan['accumulation']).backward()
            values += torch.cat([loss.detach()[None], parts]) / plan['accumulation']
        norm = torch.nn.utils.clip_grad_norm_(model.parameters(), 3)
        assert torch.isfinite(norm), (step, 'gradient')
        optimizer.step()
        elapsed = previous_elapsed + time.monotonic() - started
        if step % 50 == 0 or step == 1:
            numbers = values.cpu().tolist()
            row = dict(step=step, microbatches=step * plan['accumulation'],
                seconds=elapsed, loss=numbers[0], siSdr=numbers[1], asym5=numbers[2],
                noiseEnergy=numbers[3], level=numbers[4], absoluteWave=numbers[5],
                eventWave=numbers[6], gradientNorm=float(norm), learningRate=lr,
                speechFilesSeen=len(sampler.seen_speech), noiseFilesSeen=len(sampler.seen_noise),
                samplerStats=copy.deepcopy(sampler.stats))
            if contexts:
                row['contexts'] = contexts
            history.append(row)
            save_json(root / 'training-progress.json', dict(complete=step == total, history=history))
            print(json.dumps(row), flush=True)
        if step % 500 == 0 or step == stop:
            checkpoint(root / 'checkpoint-last.pt', model, optimizer, sampler,
                step, sha(plan_path), history, elapsed)
        if step in plan['snapshots'] or step == stop:
            checkpoint(root / f'checkpoint-{step}.pt', model, optimizer, sampler,
                step, sha(plan_path), history, elapsed)
    if stop == total:
        save_json(root / 'training-result.json', dict(complete=True,
            optimizerSteps=total, microbatches=total * plan['accumulation'],
            checkpoint=str(root / f'checkpoint-{total}.pt'),
            checkpointSha256=sha(root / f'checkpoint-{total}.pt'),
            seconds=elapsed, planSha256=sha(plan_path), history=history,
            acceptedImprovement=False, productChanged=False))
    print(json.dumps(dict(stage='complete' if stop == total else 'checkpointed',
        optimizerStep=stop, seconds=elapsed)), flush=True)


if __name__ == '__main__':
    main()
