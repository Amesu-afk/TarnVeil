"""Select audited public sources for full-model training, preserve originals."""
import argparse
import csv
import json
from pathlib import Path

from erb_expanded_training import Sampler, save_json, sha

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
p.add_argument('--prepared', type=Path, required=True)
p.add_argument('--hifi', type=Path, required=True)
args = p.parse_args()
root = args.output
root.mkdir(exist_ok=False)
source_path = args.prepared / 'training-sources.json'
sources = json.loads(source_path.read_text())
audit_path = args.prepared / 'full-content-audit.json'
audit = json.loads(audit_path.read_text())
assert audit['complete'] and audit['sourceManifestSha256'] == sha(source_path)
assert {r['sha256'] for r in audit['excluded']} == set(sources['disabledSha256'])
table_path = args.hifi / 'hifitts-clean/books_bandwidth.tsv'
table = {(r['RI'], r['BOOK_ID']): int(r['BANDWIDTH'])
    for r in csv.DictReader(table_path.open(encoding='utf-8'), delimiter='\t')}
retained, excluded = [], []
for row in sources['speech']:
    row = dict(row)
    if row.get('dataset') == 'Hi-Fi-TTS-clean':
        reader = row['speaker'].split(':')[1]
        parts = Path(row['path']).parts
        book = parts[parts.index(reader + '_clean') + 1]
        bandwidth = table[(reader, book)]
        row['publishedBookBandwidthHz'] = bandwidth
        if bandwidth < 16000:
            excluded.append(row)
            continue
    retained.append(row)
assert 'hifitts:9017' not in {r['speaker'] for r in retained}
sources.update(speech=retained, futureStageOnly=False,
    parentPreparedSourcesSha256=sha(source_path), bandwidthTableSha256=sha(table_path),
    selection='Publisher-clean training split only; additional Hi-Fi books must have published bandwidth>=16kHz. '
              '44.1kHz source remains44.1kHz,not native48kHz; converted for model clock.')
save_json(root / 'training-sources.json', sources)
save_json(root / 'bandwidth-exclusions.json', dict(rows=excluded,
    files=len(excluded), hours=sum(r['seconds'] for r in excluded)/3600))
sampler = Sampler(sources, 2026102460, 4, speaker_sampling='sqrt-duration', noise_peak_db_range=(-54, -18))
probabilities = sampler.speaker_probabilities
hifi_probability = sum(float(probabilities[i]) for i, key in enumerate(sampler.speaker_keys)
                       if key.startswith('hifitts:'))
summary = dict(speechFiles=len(retained), speechHours=sum(r['seconds'] for r in retained)/3600,
    speakers=len({r['speaker'] for r in retained}),
    hiFiHours=sum(r['seconds'] for r in retained if r.get('dataset')=='Hi-Fi-TTS-clean')/3600,
    excludedBandwidthFiles=len(excluded), excludedBandwidthHours=sum(r['seconds'] for r in excluded)/3600,
    activeNoiseFiles=sum(r['sha256'] not in set(sources['disabledSha256']) for r in sources['noise']),
    sqrtDurationHiFiProbability=hifi_probability, allSelectedSourcesPreviouslyFullyDecoded=True,
    auditSha256=sha(audit_path), sourcesSha256=sha(root / 'training-sources.json'),
    samplerSourceSha256=sha(Path(__file__).parent/'erb_expanded_training.py'),
    sourceSha256=sha(Path(__file__)), heldoutSpeaker='hifitts:9017',
    boundary='No source audio copied,modified or deleted. Unseen speaker means published identity '
        'excluded from these experimental ERB models;original shipping-model exposure is unknown.')
save_json(root / 'corpus-summary.json', summary)
print(json.dumps(summary, indent=2), flush=True)
