"""Prepare the next public pool; never modify an already-running experiment."""
import argparse
import json
from pathlib import Path

import numpy as np

from erb_expanded_training import Sampler, save_json, sha

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
p.add_argument('--local', type=Path, required=True)
p.add_argument('--download', type=Path, required=True)
args = p.parse_args()
root = args.output
root.mkdir(exist_ok=True)
assert not (root / 'corpus-summary.json').exists()
local = json.loads((args.local / 'training-sources.json').read_text())
plan = json.loads((args.local / 'plan-before-training.json').read_text())
assert sha(args.local / 'training-sources.json') == plan['trainingSourcesSha256']
summary = json.loads((args.download / 'hifitts-clean-summary.json').read_text())
assert summary['complete'] and summary['archiveGzipCrcVerified'] and summary['archiveSha256Matched']
manifest = args.download / 'hifitts-clean-manifest.jsonl'
added, excluded = [], []
for line in manifest.open(encoding='utf-8'):
    row = json.loads(line)
    if row['role'] == 'training-candidate':
        assert row['speaker'] in ['hifitts:92', 'hifitts:6097'] and row['publisherSplit'] == 'train'
        added.append(row)
    else:
        excluded.append(row)
speech = local['speech'] + added
assert len({r['sha256'] for r in speech}) == len(speech)
assert not {r['sha256'] for r in speech} & {r['sha256'] for r in excluded}
assert 'hifitts:9017' not in {r['speaker'] for r in speech}
result = dict(local, speech=speech, futureStageOnly=True,
    parentTrainingSourcesSha256=sha(args.local / 'training-sources.json'),
    hiFiManifestSha256=sha(manifest),
    hiFiArchiveSha256=summary['archiveSha256'],
    heldoutSpeakers=['hifitts:9017'],
    boundary=local['boundary'] + ' Future-stage preparation adds only Hi-Fi publisher-clean92/6097 train. '
        'Hi-Fi9017 and publisher dev/test excluded. Source44.1kHz and bandwidth limitations retained. '
        'No running training pool, optimizer, or product weights changed.')
source_path = root / 'training-sources.json'
if source_path.exists():
    assert json.loads(source_path.read_text()) == result
else:
    save_json(source_path, result)
excluded_text = ''.join(json.dumps(row) + '\n' for row in excluded)
excluded_path = root / 'excluded-hifitts.jsonl'
if excluded_path.exists():
    assert excluded_path.read_text(encoding='utf-8') == excluded_text
else:
    excluded_path.write_text(excluded_text, encoding='utf-8')
# Verify actual44.1->48k read/resampling on both eligible speakers. This check
# uses training audio only and leaves the frozen first-stage sampler unchanged.
sampler = Sampler(dict(speech=added, noise=local['noise']), 2026102444, 4)
probes = []
for speaker in ['hifitts:92', 'hifitts:6097']:
    row = next(r for r in added if r['speaker'] == speaker and r['seconds'] >= 4)
    wave = sampler.waveform(row)
    assert np.isfinite(wave).all() and len(wave) == (row['frames'] * 160 + 146) // 147
    probes.append(dict(speaker=speaker, sourceRate=44100, trainingClock=48000,
        inputFrames=row['frames'], outputFrames=len(wave), native48kHzClaim=False))
for _ in range(4):
    batch = sampler.batch()
    assert batch[0].shape == (6, 192000) and np.isfinite(batch[0]).all()
    np.testing.assert_allclose(batch[0][:4], batch[1][:4] + batch[2], rtol=0, atol=0)
combined = dict(speechFiles=len(speech), speakers=len({r['speaker'] for r in speech}),
    speechHours=sum(r['seconds'] for r in speech) / 3600,
    addedHiFiHours=sum(r['seconds'] for r in added) / 3600,
    addedHiFiSpeakers=2, excludedHiFiHours=sum(r['seconds'] for r in excluded) / 3600,
    noiseFiles=sum(r['sha256'] not in set(local.get('disabledSha256', [])) for r in local['noise']),
    storedNoiseRows=len(local['noise']),
    disabledSourceHashes=local.get('disabledSha256', []),
    preparationSourceSha256=sha(Path(__file__)),
    samplerSourceSha256=sha(Path(__file__).parent / 'erb_expanded_training.py'),
    resamplingProbes=probes, preparedOnly=True, trainingStarted=False,
    preparationNotes=['Initial resampling probe found no SciPy. Added SciPy1.16.3 '
        'to an isolated optional-runtime folder with no dependency updates; retried probes. '
        'Frozen first-stage trainer and its running environment unchanged.'],
    sourceCaveat='Hi-Fi clean is audiobook-derived, including MP3 upstream sources;44.1kHz/FLAC '
        'does not prove native fullband/lossless recording. Publisher clean has a13kHz bandwidth '
        'selection criterion. Preserve VCTK48k clean controls; do not claim high-frequency or Russian acceptance.')
save_json(root / 'corpus-summary.json', combined)
print(json.dumps(combined, indent=2), flush=True)
