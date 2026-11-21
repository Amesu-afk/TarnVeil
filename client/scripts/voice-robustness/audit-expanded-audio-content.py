"""Full decode audit for the fixed local corpus; preserve every source file."""
import argparse
import concurrent.futures
import json
from pathlib import Path
import time

import numpy as np
import soundfile as sf

from erb_expanded_training import save_json, sha

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
args = p.parse_args()
root = args.output
sources = json.loads((root / 'training-sources.json').read_text())
assert not (root / 'full-content-audit.json').exists()
started = time.monotonic()
entries = [(kind, i, row) for kind in ['speech', 'noise'] for i, row in enumerate(sources[kind])]


def inspect(entry):
    kind, index, row = entry
    result = dict(pool=kind, index=index, path=row['path'], sha256=row['sha256'])
    try:
        assert Path(row['path']).stat().st_size == row['bytes']
        wave, rate = sf.read(row['path'], dtype='float32', always_2d=True)
        assert rate == row['sampleRate'] and len(wave) == row['frames'] and len(wave) > 0
        wave = wave.mean(1)
        finite = bool(np.isfinite(wave).all())
        peak = float(np.max(np.abs(wave))) if finite else None
        result.update(sampleRate=rate, frames=len(wave), finite=finite, peak=peak,
            eligible=finite and peak > 1e-9,
            reason=None if finite and peak > 1e-9 else 'nonfinite' if not finite else 'silent-source')
    except Exception as error:
        result.update(eligible=False, reason=repr(error))
    return result


rows = []
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as executor:
    for row in executor.map(inspect, entries):
        rows.append(row)
        if len(rows) % 5000 == 0:
            print(json.dumps(dict(decoded=len(rows), total=len(entries),
                seconds=round(time.monotonic() - started))), flush=True)
bad = [r for r in rows if not r['eligible']]
result = dict(complete=True, sourceManifestSha256=sha(root / 'training-sources.json'),
    decodedFiles=len(rows), excluded=bad, rows=rows, seconds=time.monotonic() - started,
    sourceSha256=sha(Path(__file__)),
    boundary='Every current training waveform decoded. Exact silence/nonfinite/read mismatch excluded '
        'from future sampling only; originals and initial failed experiment preserved.')
save_json(root / 'full-content-audit.json', result)
print(json.dumps(dict(decodedFiles=len(rows), excluded=bad, seconds=result['seconds']), indent=2), flush=True)
