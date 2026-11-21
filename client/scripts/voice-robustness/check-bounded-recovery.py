"""Check failed replacements against an independently captured delay line."""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import soundfile as sf

p = argparse.ArgumentParser()
p.add_argument('--root', required=True)
root = Path(p.parse_args().root).resolve()
plan = json.loads((root / 'plan.json').read_text())
assert plan['breakEveryReplacement'] and plan['maxRecoveryAttempts'] == 2
assert not (root / 'bounded-checks.json').exists()
rows = []
for scene in plan['cases']:
    folder = root / 'captures' / scene['id']
    m = json.loads((folder / 'metadata.json').read_text())
    events = m['events']
    scheduled = [e for e in events if e['type'] == 'recovery-scheduled']
    rejected = [e for e in events if e['type'] == 'recovery-failed']
    connected = [e for e in events if e['type'] == 'replacement-connected']
    assert len(scheduled) == len(rejected) == len(connected) == m['attempts'] == 2
    assert not [e for e in events if e['type'] == 'crossfade-to-filter']
    assert m['activeRuntime'] == 'initial'
    assert all(r['closed'] for r in m['runtimes'] if r['id'] != 'initial')
    failure = next(e for e in events if e['type'] == 'runtime-failure' and e['runtime'] == 'initial')
    # Skip the explicit failure seam; compare until the saved source ends.
    first = int(np.ceil((failure['time'] + .1) * 48000)) - m['captureStartFrame']
    last = m['sourceStartFrame'] + scene['samples'] + 2352 - m['captureStartFrame']
    audio = {}
    for name in ['recovered', 'initial-route', 'delayed-raw']:
        audio[name], sr = sf.read(folder / (name + '.wav'), dtype='float32')
        assert sr == 48000
    selected = {k: v[first:last] for k, v in audio.items()}
    assert len(selected['recovered']) == last - first > 0
    raw_max = float(np.max(np.abs(selected['recovered'] - selected['delayed-raw'])))
    old_max = float(np.max(np.abs(selected['recovered'] - selected['initial-route'])))
    assert raw_max == old_max == 0, (raw_max, old_max)
    assert np.any(selected['recovered'] != 0)
    rows.append(dict(id=scene['id'], attempts=2, successfulSwitches=0,
                     comparisonSamples=last-first, delayedRawMaxDifference=raw_max,
                     initialRouteMaxDifference=old_max, nonzeroSignalRetained=True,
                     replacementsClosed=True))
result = dict(rows=rows, scriptSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
              scope='Explicit faults in every replacement. Two failed attempts, no switch, '
                    'same 49ms raw bypass continues sample-exact after the failure seam. '
                    'Does not exercise browser capture NS, live call or microphone.')
(root / 'bounded-checks.json').write_text(json.dumps(result, indent=2))
print(json.dumps(result))
