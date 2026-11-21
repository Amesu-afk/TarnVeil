"""Measure whether percentile normalization overrepresents loud sparse clicks."""
import argparse
import json
from pathlib import Path
import numpy as np
import soundfile as sf

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--sources', required=True)
parser.add_argument('--output', required=True)
args = parser.parse_args()
rng = np.random.default_rng(20261010)
manifest = json.loads(Path(args.sources).read_text('utf8'))
rows = []
for source in manifest['noise']:
    if Path(source).parent.name not in {'mouse_click', 'user_mouse'}:
        continue
    wave, rate = sf.read(source, dtype='float32', always_2d=True)
    if rate != 48000:
        raise ValueError('Expected 48 kHz')
    wave = wave[:48000 * 12].mean(1)
    events = np.flatnonzero(abs(wave) > max(float(np.max(abs(wave))) * .2, 1e-5))
    if not len(events):
        continue
    for _ in range(4):
        at = int(np.clip(int(rng.choice(events)) - int(rng.integers(480, 72000 - 480)), 0, max(0, len(wave) - 72000)))
        clip = wave[at:at + 72000]
        peak = float(np.max(abs(clip)))
        if peak < 1e-5:
            continue
        percentile = float(np.percentile(abs(clip), 99.8))
        requested = float(rng.uniform(.02, .12))
        old_peak = min(.25, peak * requested / max(percentile, 1e-5))
        new_peak = float(10 ** rng.uniform(np.log10(.004), np.log10(.20)))
        rows.append({'source': source, 'peak': peak, 'percentile998': percentile,
                     'requestedOld': requested, 'oldPeakAfterScaling': old_peak, 'weakProfilePeak': new_peak})
if not rows:
    raise RuntimeError('No click examples')
old, new = [[r[key] for r in rows] for key in ('oldPeakAfterScaling', 'weakProfilePeak')]
result = {'samples': len(rows), 'sourceFiles': len(set(r['source'] for r in rows)),
          'oldAtMaximumPeakFraction': float(np.mean(np.array(old) >= .24999)),
          'oldPeakP10P50P90': np.quantile(old, [.1, .5, .9]).tolist(),
          'weakPeakP10P50P90': np.quantile(new, [.1, .5, .9]).tolist(),
          'boundary': 'Training augmentation measurement, not a real microphone quality result', 'rows': rows}
Path(args.output).write_text(json.dumps(result, indent=2), encoding='utf8')
print(json.dumps({k: v for k, v in result.items() if k != 'rows'}))
