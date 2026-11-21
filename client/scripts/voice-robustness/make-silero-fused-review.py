"""Expose worst retained-speech concerns from the extended public audit."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--root',required=True);a=p.parse_args();root=Path(a.root).resolve();repo=Path(__file__).resolve().parents[3];corpus=repo/'output/voice-quiet-click-repair-20261021/development/click';load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();audit=load(root/'coverage-audit-results.json');manifest=load(corpus/'cases.json');out=root/'listening-worst';assert not out.exists();out.mkdir();examples=[]
def read(path):
 x,sr=sf.read(path,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
for ident in ['clean-p231-a18','p269-mouse1-a18']:
 row=next(r for r in audit['rows']if r['id']==ident);scene=next(c for c in manifest['cases']if c['id']==ident);paths={'A':corpus/'quiet-repair1600'/(ident+'.wav'),'B':root/'coverage-output'/(ident+'.wav'),'C':Path(scene['target'])};assert sha(paths['A'])==row['baseSha256']and sha(paths['B'])==row['outputSha256'];parts=[];timeline=[];clock=0
 for name,path in paths.items():
  x=read(path)[144000:336000].copy()*16;assert np.max(abs(x))<1;x[:240]*=np.linspace(0,1,240);x[-240:]*=np.linspace(1,0,240)
  if parts:parts.append(np.zeros(28800));clock+=.6
  parts.append(x);timeline.append({'branch':name,'start':clock,'end':clock+4});clock+=4
 destination=out/(ident+'--ABC.wav');sf.write(destination,np.concatenate(parts),48000,subtype='PCM_24');examples.append({'id':ident,'path':str(destination),'sha256':sha(destination),'sourceHashes':{key:sha(path)for key,path in paths.items()},'commonGain':16,'gainDb':float(20*np.log10(16)),'sourceInterval':[3,7],'sequence':timeline,'speechErrorGainDb':row['speechErrorGainDb'],'worst100ms':row['worst100ms']})
record={'auditSha256':sha(root/'coverage-audit-results.json'),'examples':examples,'boundary':'A fixed repair1600; B same frozen fused speech-protected pause attenuation; C original public speech reference. +24.08dB same gain in every part; no comfort added or independent normalization. First user acceptance applies only to earlier p233 clip, not these other voices. Whole/100ms numerical regressions remain unresolved; these examples are review diagnostics, no runtime, device or release certification.'};(out/'manifest.json').write_text(json.dumps(record,indent=2),encoding='utf-8');print(json.dumps({'examples':examples},indent=2))
