"""Same previously heard floor A/B, with full speech context and no diagnostic boost."""
import hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
repo=Path(__file__).resolve().parents[3];root=repo/'output/playwright/comfort-floor-ablation-20261022';load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();result=load(root/'results.json');row=next(r for r in result['rows']if r['id']=='razer-mic-12s');folder=root/row['id'];metadata=load(folder/'metadata.json');assert sha(folder/'metadata.json')==row['metadataSha256'];offset=metadata['sourceStartFrame']-metadata['captureStartFrame'];parts=[]
for branch in ['A','B']:
 path=folder/(branch+'.wav');assert sha(path)==row['captureHashes'][branch];x,sr=sf.read(path,dtype='float64');assert sr==48000;x=x[offset:offset+576000].copy();assert len(x)==576000 and np.isfinite(x).all()and np.max(abs(x))<1;x[:240]*=np.linspace(0,1,240);x[-240:]*=np.linspace(1,0,240);parts.append(x)
path=root/'listening/razer-natural-level--AB.wav';sf.write(path,np.concatenate([parts[0],np.zeros(28800),parts[1]]),48000,subtype='PCM_24')
record={'path':str(path),'sha256':sha(path),'ASeconds':[0,12],'BSeconds':[12.6,24.6],'commonGain':1,'normalization':False,'endpointFadeSamples':240,'sourceResultsSha256':sha(root/'results.json'),'scope':'Same already-recorded repair1600 output in both branches. A current additive comfort; B comfort -12dB. Full source0-12s with speech context, gain1 (previous pause diagnostic was gain40). No new denoiser or release-v3 applied; no new microphone access or training.'};(root/'listening/razer-natural-level--AB.json').write_text(json.dumps(record,indent=2),encoding='utf-8');print(json.dumps(record))
