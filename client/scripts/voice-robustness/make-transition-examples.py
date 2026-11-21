"""Expose both the speech recovery and its rejected noise/echo tradeoff."""
from pathlib import Path
import hashlib,json
import numpy as np
import soundfile as sf
root=Path(__file__).resolve().parents[3];stage=root/'output/voice-transitions-20261021';out=stage/'listening';out.mkdir(exist_ok=True)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
specs=[('speech',stage/'normalization-development/p260','p260-from-p258-room-240ms-quiet',11.0,12.2,root/'output/voice-quiet-20261019/fresh/echo/p260-from-p258-room-240ms-quiet-target.wav'),('return-control',stage/'normalization-development/negative','colored-noise',10.5,13.5,None)];rows=[];clips=[]
for name,folder,id,start,end,target in specs:
 for label,branch in [('A-v12','v12'),('B-normalized','normalized4')]:
  source=folder/(id+'--'+branch+'.wav');x,sr=sf.read(source,dtype='float32');assert sr==48000 and np.isfinite(x).all();clips.append((name+'-'+label,source,x[round(start*sr):round(end*sr)]));rows.append({'file':name+'-'+label+'.wav','source':str(source),'sourceSha256':sha(source),'start':start,'end':end})
 if target:
  x,sr=sf.read(target,dtype='float32');clips.append((name+'-C-target',target,x[round(start*sr):round(end*sr)]));rows.append({'file':name+'-C-target.wav','source':str(target),'sourceSha256':sha(target),'start':start,'end':end})
gain=min(40,.9/max(np.max(abs(x))for _,_,x in clips))
for name,source,x in clips:sf.write(out/(name+'.wav'),x*gain,48000,subtype='PCM_24')
result={'commonGain':float(gain),'clips':rows,'files':{p.name:sha(p)for p in out.glob('*.wav')},'status':'Experimental NOT accepted: automatic noise/echo regression gates failed','boundary':'Offline inference outputs with304sample fixed synthesis alignment. One common gain for speech A/B/C AND control A/B; no EQ, noise muting, per-branch normalization, peak replacement or lag fitting. Control contains far echo and colored noise, no target near speech. Personal recording excluded.'};(out/'examples.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps({'commonGain':float(gain),'files':list(result['files'])}))
