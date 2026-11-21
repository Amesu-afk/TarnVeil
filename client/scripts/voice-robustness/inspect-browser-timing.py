"""Describe captured RTP timing; offline diagnostic, never a filter oracle."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--capture',required=True);a=p.parse_args();folder=Path(a.capture).resolve()
reference,sr=sf.read(folder/'browser-reference.wav');incoming,sr2=sf.read(folder/'browser-return.wav');assert sr==sr2==48000
window=sr;maximum_lag=int(.6*sr);n=1<<(2*window+maximum_lag-1).bit_length();rows=[]
for second in range(2,min(len(reference),len(incoming))//sr+1):
    end=second*sr;start=end-window-maximum_lag;past=reference[start:end];capture=incoming[end-window:end]
    energy=np.concatenate(([0.],np.cumsum(past*past)));power=float(np.dot(capture,capture))
    convolution=np.fft.irfft(np.fft.rfft(past,n)*np.fft.rfft(capture[::-1],n),n)
    lag=np.arange(maximum_lag+1);at=maximum_lag-lag;norm=np.sqrt(np.maximum(power*(energy[at+window]-energy[at]),1e-30))
    scores=abs(convolution[at+window-1])/norm;best=int(np.argmax(scores))
    rows.append({'windowEndSeconds':second,'lagSamples':best,'lagMs':best/sr*1000,'correlation':float(scores[best]),'inputRms':float(np.sqrt(power/window))})
sha=lambda path:hashlib.sha256(path.read_bytes()).hexdigest()
result={'referenceSha256':sha(folder/'browser-reference.wav'),'captureSha256':sha(folder/'browser-return.wav'),'diagnosticSha256':sha(Path(__file__)),'rows':rows,'lagSpanSamples':max(r['lagSamples'] for r in rows)-min(r['lagSamples'] for r in rows),'boundary':'Offline one-second waveform matching against past reference, 0-600ms search. Diagnostic only; these delays are never supplied to the working filter. Not packet network latency or clock drift certification.'}
(folder/'timing-diagnostic.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(result,indent=2))
