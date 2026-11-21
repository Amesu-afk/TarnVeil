"""Bounded-future spectral impulse trial, not a production processor.

Inference sees only the denoiser output. Left and right context must both lack
the current spectral burst, so a sustained new sound is supported by one side.
This is a hypothesis, not a reliable speech/click classifier. A short consonant
can satisfy the same rule and must be checked on clean-speech controls.
"""
import numpy as np

PARAMETERS={'rate':48000,'window':512,'hop':120,'contextFrames':[3,4,5,6,7],
            'ratio':4.,'keep':.2,'lowestHz':700.,'minimumBroadbandFraction':.32,
            'futureSamplesBound':7*120+512//2}

def process(wave):
 x=np.asarray(wave,dtype=np.float64);p=PARAMETERS;size=p['window'];hop=p['hop']
 pad=size;xp=np.pad(x,(pad,pad+hop));starts=np.arange(0,len(xp)-size+1,hop)
 win=np.sqrt(np.hanning(size+1)[:-1]);frames=np.stack([xp[at:at+size]*win for at in starts])
 spectra=np.fft.rfft(frames);magnitude=abs(spectra);delta=np.zeros_like(spectra)
 bins=np.fft.rfftfreq(size,1/p['rate'])>=p['lowestHz'];events=[]
 for at in range(7,len(frames)-7):
  offsets=np.array(p['contextFrames']);left=np.median(magnitude[at-offsets],axis=0);right=np.median(magnitude[at+offsets],axis=0)
  support=np.maximum(left,right);burst=magnitude[at]>p['ratio']*np.maximum(support,1e-20)
  # Count only bins containing a non-negligible fraction of this frame's power.
  relevant=bins&(magnitude[at]>.03*np.max(magnitude[at,bins],initial=0))
  fraction=float(np.sum(burst&relevant)/max(1,np.sum(relevant)))
  if fraction<p['minimumBroadbandFraction']:continue
  active=burst&bins;keep=np.ones(len(active));keep[active]=np.maximum(p['keep'],p['ratio']*support[active]/np.maximum(magnitude[at,active],1e-20))
  delta[at]=spectra[at]*(keep-1)
  if np.any(active):events.append({'centerSample':int(starts[at]+size//2-pad),'bins':int(np.sum(active)),'broadbandFraction':fraction})
 correction=np.zeros(len(xp));norm=np.zeros(len(xp));patches=np.fft.irfft(delta,n=size)
 for at,patch in zip(starts,patches,strict=True):
  correction[at:at+size]+=patch*win;norm[at:at+size]+=win*win
 correction/=np.maximum(norm,1e-15)
 y=(x+correction[pad:pad+len(x)]).astype(np.float32)
 assert np.isfinite(y).all()
 return y,events
