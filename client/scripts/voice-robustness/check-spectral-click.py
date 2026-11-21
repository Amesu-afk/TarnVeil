"""Behavioral checks: silence, scale, bounded future, speech-veto neutrality."""
import importlib.util,json
from pathlib import Path
import numpy as np
def module(name):
 path=Path(__file__).with_name(name+'.py');spec=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
base=module('isolated-spectral-click');safe=module('speech-safe-spectral-click')
rng=np.random.default_rng(2026102108);x=rng.normal(0,.0001,12000).astype('float32');x[5400:5424]+=.02*rng.normal(0,1,24)
y,events=base.process(x);assert events
quiet,qevents=base.process(x*.03125);assert events==qevents and np.max(abs(quiet-y*.03125))<1e-8
z,ze=base.process(x*0);assert not ze and not np.any(z)
probabilities=[0.]*(len(x)//480);dry,de=safe.process(x,[1.]*len(probabilities));assert np.array_equal(dry,x)and not de
unprotected,_=safe.process(x,probabilities);assert np.array_equal(unprotected,y)
future=x.copy();future[8000:]=rng.normal(0,.03,len(x)-8000);fy,_=base.process(future)
actual_bound=7*120+512
assert np.array_equal(y[:8000-actual_bound],fy[:8000-actual_bound])
changed=list(probabilities);changed[17]=1
sy,_=safe.process(x,probabilities);sz,_=safe.process(x,changed)
assert np.array_equal(sy[:17*480-safe.PARAMETERS['futureSamplesBound']],sz[:17*480-safe.PARAMETERS['futureSamplesBound']])
print(json.dumps({'silenceExact':True,'scaleIndependentSpectralDecisions':True,'speechVetoIsExactDry':True,'zeroVetoIsBaseExact':True,'boundedFutureSamples':safe.PARAMETERS['futureSamplesBound'],'originalBaseMetadataUnderstatedBySamples':256,'baseActualFutureBound':actual_bound}))
