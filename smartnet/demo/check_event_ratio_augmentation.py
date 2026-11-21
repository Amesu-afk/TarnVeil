"""Check the actual ratios, quiet-scale behavior, edges and silence handling."""
import json
import numpy as np
from event_ratio_augmentation import scale_event_ratios

voice = .15*np.sin(np.arange(48000)*2*np.pi*230/48000).astype('float32')
noise = np.zeros_like(voice)
for at in [0, 8000, 16000, 47000, 47999]:
    noise[at] = .025
base, rows = scale_event_ratios(noise, voice, np.random.default_rng(42))
assert len(rows) == 5
assert max(abs(r['requestedDB']-r['attainedDB']) for r in rows) < 1e-5
scaled, quiet = scale_event_ratios(noise*.0316227766, voice*.0316227766, np.random.default_rng(42))
assert np.allclose(scaled, base*.0316227766, atol=1e-8)
assert all(r['voiced'] for r in quiet)
zero, silence = scale_event_ratios(noise, voice*0, np.random.default_rng(42))
assert all(not r['voiced'] and r['attainedDB'] is None for r in silence)
assert all(.003999 < r['noisePeak'] < .080001 for r in silence)
empty, rows_empty = scale_event_ratios(noise*0, voice, np.random.default_rng(42))
assert not rows_empty and not empty.any()
continuous = np.ones_like(noise)*.01
unchanged, not_clicks = scale_event_ratios(continuous, voice, np.random.default_rng(42))
assert not not_clicks and np.array_equal(unchanged, continuous)
try:
    scale_event_ratios(noise, voice, np.random.default_rng(42), ratio_min_db=2)
    raise AssertionError('Invalid range accepted')
except ValueError:
    pass
strong,strong_rows=scale_event_ratios(noise,voice,np.random.default_rng(42),ratio_min_db=12,ratio_max_db=12)
assert all(abs(r['attainedDB']-12)<1e-5 for r in strong_rows)
guard=min(1.,.7/float(abs(voice+strong).max()))
assert float(abs((voice+strong)*guard).max())<=.700001
assert max(abs(20*np.log10(r['noisePeak']*guard/(r['speechPeak']*guard))-12) for r in strong_rows)<1e-5
for minimum,maximum in [(0,25),(-121,0),(float('nan'),0),(0,float('inf'))]:
    try:
        scale_event_ratios(noise,voice,np.random.default_rng(42),minimum,maximum)
        raise AssertionError('Unsupported event range accepted')
    except ValueError:pass
print(json.dumps({'passed': True, 'events': len(rows), 'maxRatioErrorDB': max(abs(r['requestedDB']-r['attainedDB']) for r in rows),
                  'quietMinus30DBScales': True, 'silenceHasNoInventedSpeechReference': True, 'continuousNoiseFallback': True,
                  'positive12DBRatioAccurate':True,'commonPeakGuardPreservesRatio':True,'invalidRangesRejected':True}))
