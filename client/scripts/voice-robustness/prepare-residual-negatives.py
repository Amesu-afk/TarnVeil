"""Speech-free negative controls. Public clicks and declared synthetic noises."""
from pathlib import Path
import json,hashlib
import numpy as np
import soundfile as sf
root=Path(__file__).resolve().parents[3];out=root/'output/voice-quiet-20261019/negative';out.mkdir(parents=True,exist_ok=True)
if(out/'cases.json').exists():raise RuntimeError('Already prepared')
base=root/'output/voice-chain-20261019/fresh/echo';m=json.loads((base/'cases.json').read_text());c=next(c for c in m['cases']if c['id']=='p255-from-p256-room-240ms');reference=base/c['reference'];echo,sr=sf.read(base/c['echo'],dtype='float32');n=len(echo)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
active=np.zeros(n,np.float32);active[6*48000:14*48000]=1;active[17*48000:]=1
rng=np.random.default_rng(20261019);white=rng.normal(0,1,n).astype(np.float32);colored=np.zeros(n,np.float32)
for i in range(1,n):colored[i]=colored[i-1]*.96+white[i]*.04
colored*=.0004/max(np.sqrt(np.mean(colored*colored)),1e-12)
t=np.arange(n)/48000;tone=(np.sin(2*np.pi*120*t)+.5*np.sin(2*np.pi*240*t)+.25*np.sin(2*np.pi*360*t)).astype(np.float32)*.0006
click_manifest=json.loads((root/'output/voice-robustness-20261018/click/cases.json').read_text());sources=click_manifest['noiseSources'][:2];clicks=[]
for source,peak in zip(sources,[.005,.03]):
 p=Path(source['path']);x,rate=sf.read(p,dtype='float32');assert rate==48000 and sha(p)==source['sha256'];x=np.tile(x,int(np.ceil(n/len(x))))[:n];x*=peak/max(max(abs(x)),1e-12);clicks.append(x)
zero=out/'zero-target.wav';sf.write(zero,np.zeros(n,np.float32),48000,subtype='FLOAT')
plans=[('echo-only',echo),('colored-noise',echo+colored*active),('harmonic-fan',echo+tone*active),('recorded-click-soft',echo+clicks[0]*active),('recorded-click-strong',echo+clicks[1]*active),('nonlinear-echo-only',(np.tanh(echo*8)/8).astype(np.float32))]
cases=[]
for name,x in plans:
 p=out/(name+'-input.wav');sf.write(p,x,48000,subtype='FLOAT');cases.append({'id':name,'condition':name,'input':p.name,'reference':str(reference),'target':zero.name,'desiredSpeechPresent':False})
(out/'cases.json').write_text(json.dumps({'cases':cases,'clickSources':sources,'referenceSha256':sha(reference),'echoSourceSha256':sha(base/c['echo']),'boundary':'Development negative controls; clean desired speech is identically zero. Recorded public mouse samples, synthetic colored noise/harmonic fan/soft nonlinear echo. Not physical hardware or a fresh held-out quality set.'},indent=2),encoding='utf-8');print(len(cases))
