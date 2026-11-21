"""Matched examples: original shipping / accepted quiet model / fixed repair snapshot."""
import argparse,hashlib,json,struct
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--root',required=True);p.add_argument('--candidate',required=True);a=p.parse_args();repo=Path(__file__).resolve().parents[3];root=(repo/a.root).resolve();corpus=repo/'output/voice-quiet-click-repair-20261021/development/click';out=root/'listening';out.mkdir(exist_ok=True);sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
def read(path):
 x,sr=sf.read(path,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
def save(path,x):
 assert np.isfinite(x).all()and np.max(abs(x))<1
 v=np.rint(x*2**23).astype(np.int32);b=np.stack([v&255,(v>>8)&255,(v>>16)&255],axis=1).astype('uint8').tobytes();path.write_bytes(struct.pack('<4sI4s4sIHHIIHH4sI',b'RIFF',36+len(b),b'WAVE',b'fmt ',16,1,1,48000,144000,3,24,b'data',len(b))+b)
manifest=json.loads((corpus/'cases.json').read_text());examples=[];gap=np.zeros(28800)
for ident,start,end,label in [('p268-mouse1-a0',1,3,'01-normal-pause'),('clean-p268-a18',3,7,'02-quiet-clean'),('p269-mouse1-a18',3,7,'03-quiet-overlap'),('p231-mouse1-a18',1,7,'04-first-quiet-positive')]:
 scene=next(c for c in manifest['cases']if c['id']==ident);paths={'shipping':corpus/'smartnet-v54-psa'/(ident+'.wav'),'accepted':corpus/'quiet-encoder800'/(ident+'.wav'),'repair':corpus/a.candidate/(ident+'.wav'),'target':Path(scene['target'])};sl=slice(round(start*48000),round(end*48000));signals={k:read(path)[sl]for k,path in paths.items()};gain=min(40.,.9/max(np.max(abs(x))for x in signals.values()));folder=out/label;folder.mkdir(exist_ok=True)
 for name,x in signals.items():save(folder/(name+'.wav'),x*gain)
 duration=end-start;save(folder/'AB-accepted-repair.wav',np.concatenate([signals['accepted']*gain,gap,signals['repair']*gain]));save(folder/'ABC-shipping-accepted-repair.wav',np.concatenate([signals['shipping']*gain,gap,signals['accepted']*gain,gap,signals['repair']*gain]))
 examples.append({'scene':ident,'sourceStart':start,'sourceEnd':end,'folder':str(folder),'commonGain':gain,'AB':{'A accepted':[0,duration],'B repair':[duration+.6,2*duration+.6]},'ABC':{'A shipping':[0,duration],'B accepted':[duration+.6,2*duration+.6],'C repair':[2*duration+1.2,3*duration+1.2]},'sourceHashes':{k:sha(path)for k,path in paths.items()},'files':{path.name:sha(path)for path in folder.glob('*.wav')}})
(out/'examples.json').write_text(json.dumps({'candidate':a.candidate,'examples':examples,'boundary':'38-scene reused development. Same304-sample alignment, original quiet guard, no leveler/comfort/codec/captureAEC/network. Shared gain across all branches in each comparison; no loudness-normalization trick. No user listening feedback on repair yet.'},indent=2),encoding='utf-8');print(json.dumps({'output':str(out),'examples':len(examples)}))
