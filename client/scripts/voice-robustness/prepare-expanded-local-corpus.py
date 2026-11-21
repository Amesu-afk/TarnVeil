"""Freeze the larger local public pool without opening reserved voices."""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import time

from voice_source_contract import canonical_family, recording_aliases


def sha(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def save(path, value):
    path.write_text(json.dumps(value, indent=2), encoding='utf-8')


def main():
    p = argparse.ArgumentParser()
    p.add_argument('output', type=Path)
    p.add_argument('--previous', type=Path, required=True)
    args = p.parse_args()
    root = args.output
    root.mkdir(parents=True, exist_ok=True)
    assert not (root / 'training-sources.json').exists()
    old = json.loads((args.previous / 'training-sources.json').read_text())
    validation_speakers = {r['speaker'] for r in old['validation']['speech']}
    reserved = {'p295', 'p300', 'p302'}
    manifests = Path('D:/RuDiscord_test/smartnet/datasets/curated48/manifests')
    mouse_manifest = manifests.parent / 'extracted/mouse_click_cc0/manifest.jsonl'
    mice = [json.loads(line) for line in mouse_manifest.open(encoding='utf-8')]
    parents = {}

    def representative(key):
        parents.setdefault(key, key)
        if parents[key] != key:
            parents[key] = representative(parents[key])
        return parents[key]

    def keys(row):
        result = recording_aliases(row) | {'manifest-group:' + row['group']}
        try:
            result.add(canonical_family(row))
        except ValueError:
            # Some manifests intentionally group several numbered takes from
            # one rig. Union their aliases instead of treating IDs as conflicts.
            pass
        return result

    for r in mice:
        ids = sorted(keys(r))
        for key in ids[1:]:
            a, b = sorted([representative(ids[0]), representative(key)])
            parents[b] = a

    def family(row):
        return representative(next(iter(keys(row))))
    # Whole recording families, including named MacBook variants, are excluded.
    forbidden = set(old['forbiddenFamilies'])
    for r in mice:
        if r['split'] != 'train':
            forbidden.add(family(r))
    forbidden.update(canonical_family(r) for r in old['validation']['noise'])
    speech, noise = [], []
    inputs = [manifests / f'{s}.jsonl' for s in ['train', 'dev', 'test']]
    # DNS recording IDs are shared across segment suffixes and prepared aliases.
    for path in inputs[1:]:
        for line in path.open(encoding='utf-8'):
            r = json.loads(line)
            if r['role'] == 'noise':
                forbidden.add('freesound:' + r['group_id'].rsplit(':', 1)[-1])
    forbidden = {representative(k) for k in forbidden}
    for line in inputs[0].open(encoding='utf-8'):
        r = json.loads(line)
        if not r.get('primary_train_eligible'):
            continue
        path = Path(r['path'])
        if r['role'] == 'clean_speech':
            speaker = r['group_id'].rsplit(':', 1)[-1]
            if speaker in validation_speakers | reserved:
                continue
            speech.append(dict(path=str(path), speaker='vctk:' + speaker,
                dataset='VCTK', sampleRate=48000, seconds=r['duration_seconds'],
                frames=r['frames'], license='CC-BY-4.0'))
        elif r['role'] == 'noise':
            key = representative('freesound:' + r['group_id'].rsplit(':', 1)[-1])
            if key in forbidden:
                continue
            category = path.name.split('_Freesound')[0]
            # Mouth/breath recordings are not a surrogate for clean consonants.
            if category in ['breath_spit', 'munching', 'mislabeled_munching']:
                continue
            kind = 'keyboard' if category == 'typing' else 'general'
            noise.append(dict(path=str(path), family=key, kind=kind,
                dataset='DNS5-Freesound', sampleRate=48000,
                seconds=r['duration_seconds'], frames=r['frames'],
                license='CC0-1.0', category=category))
    for r in mice:
        if r['split'] != 'train' or not r['kind'].startswith('real_mouse'):
            continue
        key = family(r)
        if key in forbidden:
            continue
        license_url = r['license_url']
        assert 'creativecommons.org' in license_url and '/nc' not in license_url
        assert '/publicdomain/zero/' in license_url or '/licenses/by/' in license_url
        noise.append(dict(path=r['prepared_path'], family=key, kind='mouse',
            dataset='public-mouse', sampleRate=48000, seconds=r['duration_seconds'],
            frames=r['samples'], license=license_url, sourceUrl=r['source_url'],
            expectedSha256=r['prepared_sha256']))
    # One content hash is one recording; no duplicate duration inflation.
    started = time.monotonic()
    seen = set()
    duplicates = []
    for name, rows in [('speech', speech), ('noise', noise)]:
        retained = []
        for i, r in enumerate(rows):
            path = Path(r['path'])
            assert path.is_file() and not any(t in str(path).lower()
                for t in ['own_mouse', 'user_', '_quarantine_noncommercial'])
            value = sha(path)
            assert not r.get('expectedSha256') or value == r['expectedSha256']
            if value in seen:
                duplicates.append(dict(path=str(path), sha256=value))
                continue
            seen.add(value)
            r.update(sha256=value, bytes=path.stat().st_size)
            retained.append(r)
            if (i + 1) % 2000 == 0:
                print(json.dumps(dict(stage='hashing', pool=name, files=i + 1,
                    total=len(rows), seconds=round(time.monotonic() - started))), flush=True)
        if name == 'speech':
            speech = retained
        else:
            noise = retained
    assert not {r['family'] for r in noise} & forbidden
    assert not {r['speaker'].split(':')[-1] for r in speech} & (validation_speakers | reserved)
    counts = collections.Counter(r['kind'] for r in noise)
    assert counts['mouse'] > 200 and counts['keyboard'] > 500
    result = dict(schemaVersion=1, speech=speech, noise=noise,
        excludedSpeakers=sorted(validation_speakers | reserved),
        forbiddenNoiseFamilies=sorted(forbidden), duplicates=duplicates,
        sourceManifests={str(p): sha(p) for p in inputs + [mouse_manifest]},
        previousSourcesSha256=sha(args.previous / 'training-sources.json'),
        boundary='From-scratch expanded public-only study. Original train split plus additional exclusions. '
            'Current development speakers and reserved p295/p300/p302 excluded. '
            'Recording-family separation does not establish physical-device identity. '
            'DNS general noise is not counted as mouse/keyboard hours. No capture or deployment.')
    save(root / 'training-sources.json', result)
    summary = dict(speechFiles=len(speech), speakers=len({r['speaker'] for r in speech}),
        speechHours=sum(r['seconds'] for r in speech) / 3600,
        noiseFiles=len(noise), noiseFamilies=len({r['family'] for r in noise}),
        noiseByKind={k: dict(files=sum(r['kind'] == k for r in noise),
            families=len({r['family'] for r in noise if r['kind'] == k}),
            hours=sum(r['seconds'] for r in noise if r['kind'] == k) / 3600) for k in counts},
        duplicatesRemoved=len(duplicates), sha256=sha(root / 'training-sources.json'),
        seconds=time.monotonic() - started)
    save(root / 'corpus-summary.json', summary)
    print(json.dumps(summary, indent=2), flush=True)


if __name__ == '__main__':
    main()
