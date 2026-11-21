"""Freeze additional local source-disjoint cases before balanced fine-tuning."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np
import soundfile as sf

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root', required=True)
parser.add_argument('--output', required=True)
parser.add_argument('--seed', type=int, default=20261006)
parser.add_argument('--prefix', default='fresh')
parser.add_argument('--exclude-sources', action='append', default=[], help='Prior training source manifests')
parser.add_argument('--exclude-corpus', action='append', default=[])
args = parser.parse_args()
project, out = Path(args.project_root).resolve(), Path(args.output).resolve()
out.mkdir(parents=True, exist_ok=True)
rng = np.random.default_rng(args.seed)
rate, count = 48000, 48000 * 6
speakers = ['p225', 'p226', 'p227', 'p228', 'p229', 'p230']
excluded_speakers, excluded_noise = set(), set()
for path in args.exclude_sources:
    prior = json.loads(Path(path).read_text('utf8'))
    for name in prior['clean']:
        parts = Path(name).parts
        if 'vctk48' in parts:
            excluded_speakers.add(parts[parts.index('vctk48') + 1])
    excluded_noise.update(prior['noise'])
for path in args.exclude_corpus:
    prior = json.loads(Path(path).read_text('utf8'))
    excluded_speakers.update(prior.get('heldOutSpeakers', []))
    excluded_noise.update(s['noise'] for s in prior['scenes'] if s.get('noise'))
if args.exclude_sources:
    speakers = [p.name for p in sorted((project / 'data/vctk48').iterdir())
                if p.is_dir() and p.name not in excluded_speakers][:6]
    if len(speakers) != 6:
        raise RuntimeError('Need six speakers excluded from prior fine-tuning')

def read(path):
    audio, sr = sf.read(path, dtype='float32', always_2d=True)
    if sr != rate:
        raise ValueError(f'Expected 48 kHz: {path}')
    return audio.mean(1)

def fit(audio):
    return np.resize(audio, count).astype('float32')

def normalize(audio, peak):
    audio = audio * (peak / max(float(np.percentile(abs(audio), 99.9)), 1e-6))
    return audio * min(1., .85 / max(float(np.max(abs(audio))), 1e-6))

scenes, cases = [], []
for index, speaker in enumerate(speakers):
    paths = sorted((project / 'data/vctk48' / speaker).glob('*.wav'))
    rng.shuffle(paths)
    chosen = next(p for p in paths if sf.info(p).frames >= count)
    speech = normalize(read(chosen)[:count], .3)
    # Fixed pauses with 10 ms fades test noise suppression at speech boundaries.
    envelope = np.ones(count, dtype='float32')
    for start, end in [(rate * 2, rate * 5 // 2), (rate * 4, rate * 9 // 2)]:
        envelope[start:end] = 0
        ramp = np.linspace(0, 1, 480, dtype='float32')
        envelope[start - 480:start] = ramp[::-1]
        envelope[end:end + 480] = ramp
    speech *= envelope
    kind = ['computer_keyboard', 'typing', 'mouse_click', 'user_mouse', 'user_keyboard', 'clickety_clack'][index]
    noises = [p for p in sorted((project / 'data/mechanical48/eval' / kind).glob('*.wav'))
              if str(p) not in excluded_noise]
    if not noises and args.exclude_sources:
        kind = 'mouse_click' if 'mouse' in kind else 'computer_keyboard'
        noises = [p for p in sorted((project / 'data/mechanical48/eval' / kind).glob('*.wav'))
                  if str(p) not in excluded_noise]
    if not noises:
        raise RuntimeError(f'Missing held-out noise: {kind}')
    noise_path = noises[(index * 7 + 1) % len(noises)]
    noise = fit(read(noise_path))
    noise = np.roll(noise, 7153 * (index + 1))
    noise = np.clip(noise * (.06 / max(float(np.percentile(abs(noise), 99.8)), 1e-5)), -.18, .18)
    # Synthetic stationary background is labelled as such, not a device recording.
    white = rng.normal(0, 1, count).astype('float32')
    low = np.convolve(white, np.ones(32, dtype='float32') / 32, mode='same')
    background = .009 * low / max(float(np.std(low)), 1e-6)
    background += .004 * np.sin(np.arange(count) * (2 * np.pi * 60 / rate)).astype('float32')
    for suffix, corruption, category, source in [('clean', np.zeros(count), 'clean', None),
                                                ('mechanical', noise, kind, str(noise_path)),
                                                ('background', background, 'synthetic_background', None)]:
        identifier = f'{args.prefix}-{speaker}-{suffix}'
        input_path, target_path = out / f'{identifier}-input.wav', out / f'{identifier}-target.wav'
        sf.write(input_path, speech + corruption, rate, subtype='FLOAT')
        sf.write(target_path, speech, rate, subtype='FLOAT')
        scenes.append({'id': identifier, 'speech': str(chosen), 'speaker': speaker, 'noise': source,
                       'kind': category, 'syntheticMixture': True,
                       'inputSha256': hashlib.sha256(input_path.read_bytes()).hexdigest(),
                       'targetSha256': hashlib.sha256(target_path.read_bytes()).hexdigest()})
        cases.append({'id': identifier, 'kind': category, 'split': 'fresh-holdout',
                      'input': input_path.name, 'target': target_path.name})
(out / 'corpus.json').write_text(json.dumps({'seed': args.seed, 'heldOutSpeakers': speakers,
    'boundary': 'Excluded speakers from this fine-tuning; original v54 exposure unknown; offline constructed mixtures',
    'scenes': scenes}, ensure_ascii=False, indent=2), encoding='utf8')
(out / 'cases.json').write_text(json.dumps({'cases': cases}, indent=2), encoding='utf8')
print(json.dumps({'scenes': len(scenes), 'speakers': speakers, 'output': str(out)}))
