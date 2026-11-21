import argparse,hashlib,json,struct
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('root');p.add_argument('candidate');a=p.parse_args();root=Path(a.root).resolve();corpus=root/'development/click';out=root/('listening-'+a.candidate);out.mkdir(exist_ok=True);sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
def read(p):
 x,sr=sf.read(p,dtype='float32');assert sr==48000 and np.isfinite(x).all();return x
def save(p,x):
 v=np.clip(np.rint(x*(2**23)),-2**23,2**23-1).astype(np.int32);b=np.stack([v&255,(v>>8)&255,(v>>16)&255],axis=1).astype('uint8').tobytes();p.write_bytes(struct.pack('<4sI4s4sIHHIIHH4sI',b'RIFF',36+len(b),b'WAVE',b'fmt ',16,1,1,48000,144000,3,24,b'data',len(b))+b)
id='p231-mouse1-a18';scene=next(c for c in load(corpus/'cases.json')['cases']if c['id']==id);paths={'A-previous':corpus/'smartnet-v54-psa'/(id+'.wav'),'B-trained':corpus/a.candidate/(id+'.wav'),'C-target':Path(scene['target'])};sl=slice(48000,336000);signals={k:read(p)[sl]for k,p in paths.items()};gain=min(40.,.9/max(np.max(abs(x))for x in signals.values()))
for k,x in signals.items():save(out/(k+'.wav'),x*gain)
gap=np.zeros(28800,dtype='float32');combined=np.concatenate([signals['A-previous']*gain,gap,signals['B-trained']*gain]);save(out/'AB-single-player.wav',combined)
r={'scene':id,'sourceSelection':'Same quiet recorded-mouse scene as the preceding audit and rejected spectral example; not chosen by new candidate metrics.','candidate':a.candidate,'sourceStart':1,'sourceEnd':7,'commonGain':float(gain),'sequence':[{'label':'A previous','start':0,'end':6},{'label':'gap','start':6,'end':6.6},{'label':'B trained','start':6.6,'end':12.6}],'sourceHashes':{k:sha(p)for k,p in paths.items()},'files':{p.name:sha(p)for p in out.glob('*.wav')},'boundary':'Experimental NN outputs through production quiet guard, fixed304 alignment. No post-leveler, comfort noise, capture AEC, codec or network. Candidate currently fails numerical speech-preservation checks; these clips are diagnostic, not an accepted replacement.'};(out/'examples.json').write_text(json.dumps(r,indent=2),encoding='utf-8');print(json.dumps({'output':str(out),'gain':float(gain),'candidate':a.candidate}))
