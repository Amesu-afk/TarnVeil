"""Freeze new utterances with real mouse sources and explicit reuse limitations."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np
import soundfile as sf

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root', required=True)
parser.add_argument('--output', required=True)
parser.add_argument('--exclude-sources', action='append', required=True)
parser.add_argument('--exclude-corpus', action='append', required=True)
parser.add_argument('--seed', type=int, default=20261016)
args = parser.parse_args()
project, out = Path(args.project_root).resolve(), Path(args.output).resolve()
out.mkdir(parents=True, exist_ok=True)
rng = np.random.default_rng(args.seed)
excluded_speakers, trained_noise = set(), set()
for path in args.exclude_sources:
    data = json.loads(Path(path).read_text('utf8'))
    for name in data['clean']:
        parts = Path(name).parts
        if 'vctk48' in parts:
            excluded_speakers.add(parts[parts.index('vctk48') + 1])
    trained_noise.update(str(Path(p).resolve()).lower() for p in data['noise'])
prior_noise, prior_speakers, prior_speech = set(), set(), set()
for path in args.exclude_corpus:
    data = json.loads(Path(path).read_text('utf8'))
    prior_speakers.update(data.get('heldOutSpeakers', []))
    prior_speech.update(str(Path(s['speech']).resolve()).lower() for s in data['scenes'])
    prior_noise.update(str(Path(s['noise']).resolve()).lower() for s in data['scenes'] if s.get('noise'))
speakers = [p for p in sorted((project / 'data/vctk48').iterdir())
            if p.is_dir() and p.name not in excluded_speakers][:6]
# The nine local eval mouse files have all been used in prior evaluation.
# They are absent from the checked fine-tunings, but are NOT unseen devices.
noises = [(kind, p) for kind in ['mouse_click', 'user_mouse']
          for p in sorted((project / 'data/mechanical48/eval' / kind).glob('*.wav'))
          if str(p.resolve()).lower() not in trained_noise]
if len(speakers) != 6 or len(noises) < 6:
    raise RuntimeError('Need six fine-tuning-disjoint speakers and mouse files')
rate, count = 48000, 6 * 48000

def read(path):
    audio, sr = sf.read(path, dtype='float32', always_2d=True)
    if sr != rate:
        raise ValueError('Expected 48 kHz source')
    return audio.mean(1)

scenes, cases = [], []
for index, speaker in enumerate(speakers):
    paths = list(speaker.glob('*.wav'))
    rng.shuffle(paths)
    chosen = next(p for p in paths if sf.info(p).frames >= count
                  and str(p.resolve()).lower() not in prior_speech)
    speech = read(chosen)[:count]
    speech *= .3 / max(float(np.percentile(abs(speech), 99.9)), 1e-6)
    speech *= min(1., .65 / max(float(np.max(abs(speech))), 1e-6))
    for start, end in [(2 * rate, 5 * rate // 2), (4 * rate, 9 * rate // 2)]:
        speech[start:end] = 0
        ramp = np.linspace(0, 1, 480, dtype='float32')
        speech[start - 480:start] *= ramp[::-1]
        speech[end:end + 480] *= ramp
    kind, noise_path = noises[index]
    mouse = np.resize(read(noise_path), count).astype('float32')
    mouse = np.roll(mouse, 6841 * (index + 1))
    mouse /= max(float(np.max(abs(mouse))), 1e-6)
    for suffix, peak in [('clean', 0.), ('quiet-mouse', .015), ('mouse', .08)]:
        identifier = f'mousehold-{speaker.name}-{suffix}'
        input_path, target_path = out / (identifier + '-input.wav'), out / (identifier + '-target.wav')
        sf.write(input_path, speech + mouse * peak, rate, subtype='FLOAT')
        sf.write(target_path, speech, rate, subtype='FLOAT')
        source = str(noise_path) if peak else None
        scenes.append({'id': identifier, 'speech': str(chosen), 'speaker': speaker.name,
                       'noise': source, 'kind': kind if peak else 'clean',
                       'noisePeak': peak, 'syntheticMixture': True,
                       'speakerPreviouslyEvaluated': speaker.name in prior_speakers,
                       'noiseSourcePreviouslyEvaluated': bool(peak and str(noise_path.resolve()).lower() in prior_noise),
                       'inputSha256': hashlib.sha256(input_path.read_bytes()).hexdigest(),
                       'targetSha256': hashlib.sha256(target_path.read_bytes()).hexdigest()})
        cases.append({'id': identifier, 'kind': kind if peak else 'clean',
                      'split': 'new-utterances-reused-eval-speakers-and-mice',
                      'input': input_path.name, 'target': target_path.name})
manifest = {'seed': args.seed, 'heldOutSpeakers': [p.name for p in speakers],
            'boundary': 'New utterances from fine-tuning-disjoint but previously evaluated speakers; previously evaluated mouse sources; original v54 exposure and physical device independence unknown',
            'scenes': scenes}
(out / 'corpus.json').write_text(json.dumps(manifest, indent=2), encoding='utf8')
(out / 'cases.json').write_text(json.dumps({'cases': cases}, indent=2), encoding='utf8')
print(json.dumps({'scenes': len(scenes), 'speakers': manifest['heldOutSpeakers'],
                  'mouseSourcesPreviouslyEvaluated': True, 'speakersPreviouslyEvaluated': True}))
