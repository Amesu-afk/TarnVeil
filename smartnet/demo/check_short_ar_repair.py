"""Check scale-independent decisions, exact silence and bounded future reads."""
import json
import numpy as np
from short_ar_repair import prepare,repair

rng=np.random.default_rng(20261103)
t=np.arange(7200)/48000
x=(.01*np.sin(2*np.pi*180*t)+.005*np.sin(2*np.pi*540*t)).astype('float32')
x[3900:3904]+=.12
y,events=repair(x,prepare(x),6.,48)
q,quiet_events=repair(x*.0316227766,prepare(x*.0316227766),6.,48)
assert events==quiet_events
scale_error=float(abs(q-y*.0316227766).max())
assert scale_error<1e-8 and np.isfinite(y).all()
zero,zero_events=repair(x*0,prepare(x*0),6.,48)
assert not zero_events and not np.any(zero)
changed=x.copy()
changed[6000:]=rng.normal(0,.1,len(x)-6000)
future,_=repair(changed,prepare(changed),6.,48)
# A detector block spans 240 samples and interpolation needs 27 extra samples.
assert np.array_equal(y[:6000-267],future[:6000-267])
assert abs(y[3900:3904]).max()<abs(x[3900:3904]).max()
print(json.dumps({'passed':True,'finite':True,'silenceExact':True,'sameScaleIndependentEvents':True,
                  'scaleMaxError':scale_error,'boundedFutureSamples':267,'impulsePeakReduced':True,
                  'repairedEvents':len(events),'prototypeOnly':True}))
