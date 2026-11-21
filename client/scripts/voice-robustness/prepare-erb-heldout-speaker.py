"""Freeze one previously untrained published speaker before full-model fitting."""
import argparse
import csv
import hashlib
import io
import json
from pathlib import Path
import zipfile

import numpy as np
import soundfile as sf

from erb_expanded_training import Sampler, save_json, sha
from voice_source_contract import canonical_family

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
p.add_argument('--hifi', type=Path, required=True)
args = p.parse_args()
root = args.output
assert not (root / 'heldout-scenes-before-training.json').exists()
sources = json.loads((root / 'training-sources.json').read_text())
assert 'hifitts:9017' not in {r['speaker'] for r in sources['speech']}
table_path = args.hifi / 'hifitts-clean/books_bandwidth.tsv'
table = {(r['RI'], r['BOOK_ID']): int(r['BANDWIDTH'])
    for r in csv.DictReader(table_path.open(encoding='utf-8'), delimiter='\t')}
pool = []
for line in (args.hifi / 'hifitts-clean-manifest.jsonl').open(encoding='utf-8'):
    row = json.loads(line)
    if row['speaker'] != 'hifitts:9017' or row['publisherSplit'] != 'test' or row['seconds'] < 4:
        continue
    parts = Path(row['path']).parts
    book = parts[parts.index('9017_clean') + 1]
    if table[('9017', book)] >= 16000:
        row['publishedBookBandwidthHz'] = table[('9017', book)]
        pool.append(row)
pool.sort(key=lambda r: r['sha256'])
assert len(pool) >= 12
rng = np.random.default_rng(2026102461)
voices = [pool[int(i)] for i in rng.choice(len(pool), 12, replace=False)]
families = {r['family'] for r in sources['noise']}
mice = []
mouse_manifest = Path('D:/RuDiscord_test/smartnet/datasets/curated48/extracted/mouse_click_cc0/manifest.jsonl')
for line in mouse_manifest.open(encoding='utf-8'):
    row = json.loads(line)
    if row['split'] not in ['dev', 'test'] or row['kind'] != 'real_mouse' or 'freesound.org/' not in row['source_url']:
        continue
    family = canonical_family(row)
    license_url = row['license_url']
    if family not in families and ('/licenses/by/' in license_url or '/publicdomain/zero/' in license_url):
        mice.append(row)
assert len({canonical_family(r) for r in mice}) >= 4
mice.sort(key=lambda r: r['prepared_sha256'])
archive = args.hifi / 'keyboard-19453177.zip'
download = json.loads((args.hifi / 'keyboard-download.json').read_text())
assert sha(archive) == download['sha256']
keys = []
with zipfile.ZipFile(archive) as z:
    for name in sorted(z.namelist()):
        if name.endswith('.wav'):
            data = z.read(name)
            wave, rate = sf.read(io.BytesIO(data), dtype='float32', always_2d=True)
            assert rate == 48000 and np.isfinite(wave).all()
            keys.append((name, wave.mean(1), hashlib.sha256(data).hexdigest()))
assert len(keys) == 114
loader = Sampler(sources, 2026102461, 4)
folder = root / 'heldout-speaker-validation'
folder.mkdir()
zero = np.zeros(192000, dtype='float32')
rows = []


def voice(row, level):
    full = loader.waveform(row)
    offset = int(rng.integers(max(1, len(full) - len(zero) + 1)))
    wave = full[offset:offset + len(zero)].copy()
    assert len(wave) == len(zero)
    rms = float(np.sqrt(np.mean(wave.astype('float64') ** 2)))
    assert rms > 1e-8
    gain = min(10 ** (level / 20) / rms, .75 / float(abs(wave).max()))
    return (wave * gain).astype('float32'), offset


def noise_record(family, index):
    if family == 'mouse':
        row = mice[index % len(mice)]
        assert sha(row['prepared_path']) == row['prepared_sha256']
        wave, rate = sf.read(row['prepared_path'], dtype='float32', always_2d=True)
        assert rate == 48000
        return wave.mean(1), dict(path=row['prepared_path'], sha256=row['prepared_sha256'],
            family=canonical_family(row), sourceUrl=row['source_url'], license=row['license_url'])
    name, wave, digest = keys[(13 * index + 7) % len(keys)]
    return wave, dict(archive=str(archive), member=name, sha256=digest,
        family='zenodo:19453177', license='CC-BY-4.0')


def placed_noise(recorded, speech, level):
    assert np.isfinite(recorded).all() and abs(recorded).max() > 1e-9
    energies = np.mean(speech.reshape(-1, 480) ** 2, axis=1)
    active = np.flatnonzero(energies > max(float(energies.max()) * .2, 1e-12))
    event = int(active[len(active)//2]) * 480 + 240 if len(active) else 96000
    peak = int(np.argmax(abs(recorded)))
    source_start, destination = max(0, peak-event), max(0, event-peak)
    count = min(len(recorded)-source_start, len(zero)-destination)
    wave = zero.copy()
    wave[destination:destination+count] = recorded[source_start:source_start+count]
    wave *= 10 ** (level/20) / float(abs(wave).max())
    return wave, destination + peak - source_start


def emit(kind, index, s, n, prefix, metadata):
    start = round(prefix * 48000)
    speech, noise = [np.zeros(480000, dtype='float32') for _ in range(2)]
    speech[start:start+len(s)] = s
    noise[start:start+len(n)] = n
    ident = f'hifi-heldout-{kind}-{index:02d}'
    assert abs(speech+noise).max() < .98
    row = dict(id=ident, kind=kind, split='development', family=metadata.pop('family', 'keyboard'),
        evaluationGroup='hifitts-heldout24', activeStartSeconds=prefix, activeEndSeconds=prefix+4,
        actualSpeechRmsDbfs=float(20*np.log10(max(float(np.sqrt(np.mean(s.astype('float64')**2))),1e-20))),
        **metadata)
    for field, wave in [('input',speech+noise),('target',speech),('noise',noise)]:
        path=folder/(ident+'-'+field+'.wav')
        sf.write(path,wave,48000,subtype='FLOAT')
        row[field]=str(path)
        row[field+'Sha256']=sha(path)
    row['baselineFile']=str(folder/'current-reference'/(ident+'.wav'))
    row['baselineSha256']=None
    rows.append(row)


for i in range(8):
    for j, level in enumerate([-24,-42]):
        s, offset = voice(voices[i], level)
        family='mouse' if (i+j)%2==0 else 'keyboard'
        recorded, source=noise_record(family,i+j)
        n,event=placed_noise(recorded,s,[-26,-34,-42,-50][(i+j)%4])
        prefix=[.1,1.,3.,5.5][(i+j)%4]
        emit('mixture',2*i+j,s,n,prefix,dict(family=family,speechSource=voices[i],speechOffset48k=offset,
            requestedSpeechRmsDbfs=level,noiseSource=source,eventSample=round(prefix*48000)+event))
for i in range(4):
    level=-24 if i<2 else -42
    s,offset=voice(voices[8+i],level)
    emit('control',i,s,zero,[.1,1.,3.,5.5][i],dict(speechSource=voices[8+i],speechOffset48k=offset,
        requestedSpeechRmsDbfs=level))
for i,family in enumerate(['mouse','keyboard']):
    recorded,source=noise_record(family,20+i)
    n,event=placed_noise(recorded,zero,[-26,-42][i])
    emit('noise-only',i,zero,n,1.,dict(family=family,noiseSource=source))
for i in range(2):
    emit('silence',i,zero,zero,[.1,5.5][i],{})
assert len(rows)==24
scope='One published Hi-Fi speaker9017 excluded from the entire experimental ERB training lineage. '
scope+='Previously exposed validation noise families;no new-device claim. Current shipping-model exposure unknown. '
scope+='Freeze before full-model fitting;experimental models may see these scenes only after both final candidates are fixed.'
save_json(folder/'cases.json',dict(rate=48000,cases=rows,boundary=scope))
save_json(root/'heldout-scenes-before-training.json',dict(cases=rows,boundary=scope,
    sourceSha256=sha(Path(__file__)),trainingSourcesSha256=sha(root/'training-sources.json'),
    bandwidthTableSha256=sha(table_path),keyboardArchiveSha256=sha(archive),
    uniqueSpeakers=1,uniqueSpeechFiles=12,baselineModel='smartnet-v54-clicks-v1'))
print(json.dumps(dict(cases=24,uniqueSpeakers=1,uniqueSpeechFiles=12,trainingOverlap=False)),flush=True)
