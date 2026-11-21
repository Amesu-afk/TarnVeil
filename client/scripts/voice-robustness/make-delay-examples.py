import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('baseline');p.add_argument('candidate');p.add_argument('output');a=p.parse_args();folders=[Path(a.baseline),Path(a.candidate)];out=Path(a.output);out.mkdir(parents=True,exist_ok=True);sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'));signals=[];rows=[]
for label,folder in zip(['A-previous','B-selected'],folders,strict=True):
 meta=load(folder/'metadata.json');origin=meta['sourceStartFrame']/48000;counts={h['underrunSamples']for h in meta['history']if 15<=h.get('time',0)-origin<=21 and'underrunSamples'in h};assert len(counts)==1,'Audio gaps around listening interval'
 path=folder/'aligned.wav';x,sr=sf.read(path,dtype='float32');assert sr==48000;signals.append((label,x[17*48000:20*48000]));rows.append({'label':label,'source':str(path),'sha256':sha(path),'metadataSha256':sha(folder/'metadata.json'),'fullCaptureUnderrunSamples':meta['stats']['underrunSamples'],'listeningIntervalCounterUnchanged':True})
meta=load(folders[0]/'metadata.json');corpus=Path(meta['config']['corpus']);manifest=load(corpus/'cases.json');scene=next(c for c in manifest['cases']if c['id']==meta['config']['id']);target=corpus/scene['target'];x,sr=sf.read(target,dtype='float32');signals.append(('C-target',x[17*48000:20*48000]));gain=min(40,.9/max(np.max(abs(x))for _,x in signals))
for label,x in signals:sf.write(out/(label+'.wav'),x*gain,48000,subtype='PCM_24')
result={'sceneId':scene['id'],'startSeconds':17,'endSeconds':20,'commonGain':float(gain),'sourceRows':rows,'targetSha256':sha(target),'files':{p.name:sha(p)for p in out.glob('*.wav')},'boundary':'Actual serial browser model outputs, same fixed source clocks and common gain. Numerically strongest fresh case selected for demonstration, not a typical-effect estimate. No gaps occurred around this clip; full capture health reported separately. C is clean constructed near speech.'};(out/'examples.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps({'commonGain':float(gain),'scene':scene['id']}))
