"""Conservative speech-evidence veto for the isolated spectral experiment."""
import hashlib,importlib.util
from pathlib import Path
import numpy as np
path=Path(__file__).with_name('isolated-spectral-click.py')
spec=importlib.util.spec_from_file_location('isolated',path);base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
PARAMETERS={**base.PARAMETERS,'baseProcessorSha256':hashlib.sha256(path.read_bytes()).hexdigest(),
 'speechEvidenceThreshold':.1,'speechPreviewSamples':960,'speechHangoverSamples':12000,
 'protectionRampSamples':480,'baseFutureSamplesBoundCorrected':7*120+512,
 'futureSamplesBound':480+960+240}

def process(wave,probabilities):
 x=np.asarray(wave,dtype=np.float64);assert len(probabilities)==(len(x)+479)//480
 y,events=base.process(x);protection=np.zeros(len(x))
 for i,p in enumerate(probabilities):
  assert np.isfinite(p)and 0<=p<=1
  if p>=PARAMETERS['speechEvidenceThreshold']:
   start=max(0,i*480-PARAMETERS['speechPreviewSamples']);end=min(len(x),(i+1)*480+PARAMETERS['speechHangoverSamples']);protection[start:end]=1
 # Fade only the optional correction; the original model waveform is never gated.
 ramp=PARAMETERS['protectionRampSamples'];padded=np.pad(protection,(ramp//2,ramp//2-1))
 protection=np.convolve(padded,np.ones(ramp)/ramp,mode='valid')
 result=(x+(y-x)*(1-protection)).astype(np.float32)
 kept=[]
 for e in events:
  index=min(len(x)-1,max(0,e['centerSample']))
  if protection[index]<1-1e-12:kept.append({**e,'speechProtection':float(protection[index])})
 return result,kept
