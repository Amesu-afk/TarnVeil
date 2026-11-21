"""Noise-only feasibility probe; no voice is used for fitting the dictionary."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np
import soundfile as sf

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('--noise', required=True)
p.add_argument('--output', required=True)
a = p.parse_args()
wave, rate = sf.read(a.noise, dtype='float32', always_2d=True)
if rate != 48000 or not np.isfinite(wave).all():
    raise ValueError('Finite 48 kHz noise-only recording required')
wave = wave.mean(1)
hp = wave - np.convolve(wave, np.ones(16)/16, mode='same')
active = np.flatnonzero(abs(hp) > max(float(abs(hp).max())*.12, 1e-6))
groups = np.split(active, np.flatnonzero(np.diff(active)>576)+1)
events = [int(g[np.argmax(abs(hp[g]))]) for g in groups if len(g)]
events = [i for i in events if 144 <= i < len(wave)-576]
pieces = np.array([hp[i-144:i+576] for i in events], dtype='float64')
pieces /= np.maximum(np.linalg.norm(pieces, axis=1, keepdims=True), 1e-18)
split = int(len(events)*.5)
if split < 4:
    raise ValueError('Insufficient clicks for separate template and test halves')
scores = []
for sample in pieces[split:]:
    # Small alignment jitter permitted; held-out events are never templates.
    best = max(float(abs(np.correlate(np.pad(sample, (96,96)), template, mode='valid')).max())
               for template in pieces[:split])
    scores.append(best)
report = {'noiseSha256':hashlib.sha256(Path(a.noise).read_bytes()).hexdigest(),
          'events':len(events), 'fitEvents':split, 'testEvents':len(scores),
          'withinRecordingTestOnly':True, 'voiceFitted':False,
          'bestWaveformCorrelationMedian':float(np.median(scores)),
          'bestWaveformCorrelationP10':float(np.percentile(scores,10)),
          'bestWaveformCorrelationMax':max(scores), 'supportsNoProductionClaim':True}
Path(a.output).write_text(json.dumps(report, indent=2), encoding='utf8')
print(json.dumps(report))
