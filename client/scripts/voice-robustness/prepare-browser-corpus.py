"""Build decoder-output tests from one validated public-corpus RTP capture."""
import argparse,hashlib,json,struct
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--capture',required=True);p.add_argument('--desired',required=True);p.add_argument('--output',required=True);a=p.parse_args()
capture=Path(a.capture).resolve();desired_path=Path(a.desired).resolve();out=Path(a.output).resolve()/'echo'
if (out/'cases.json').exists():raise RuntimeError('Choose a new corpus output')
out.mkdir(parents=True,exist_ok=True)
def read(path):
    x,sr=sf.read(path,dtype='float32');assert sr==48000 and x.ndim==1 and np.isfinite(x).all();return x
sha=lambda path:hashlib.sha256(path.read_bytes()).hexdigest()
def save(name,x):
    x=np.asarray(x,dtype='<f4');assert np.isfinite(x).all() and abs(x).max()<1
    body=x.tobytes();header=struct.pack('<4sI4s4sIHHIIHH4sI',b'RIFF',36+len(body),b'WAVE',b'fmt ',16,3,1,48000,192000,4,32,b'data',len(body));(out/(name+'.wav')).write_bytes(header+body);return name+'.wav'
reference=read(capture/'browser-reference.wav');returned=read(capture/'browser-return.wav');desired=read(desired_path);n=20*48000
assert min(len(reference),len(returned),len(desired))>=n
reference=reference[:n];returned=returned[:n];desired=desired[:n].copy();desired[:6*48000]=0;desired[14*48000:17*48000]=0
assert np.sqrt(np.mean(returned**2))>1e-5
cases=[]
for condition in ['no-echo','browser-double-talk','browser-disappears']:
    for scale in [1.,.1,.03]:
        key=condition+'-'+str(scale);s=desired*scale;e=returned.copy()
        if condition=='no-echo':e.fill(0)
        if condition=='browser-disappears':e[10*48000:]=0
        cases.append({'id':key,'condition':'no-echo' if condition=='no-echo' else condition,'referenceSpeaker':'public-captured-source','desiredSpeaker':desired_path.stem,'desiredScale':scale,'input':save(key+'-input',s+e),'reference':save(key+'-reference',reference),'target':save(key+'-target',s),'echo':save(key+'-echo',e)})
key='browser-echo-only';zero=np.zeros(n,dtype=np.float32)
cases.append({'id':key,'condition':key,'referenceSpeaker':'public-captured-source','desiredSpeaker':'none','desiredScale':0,'input':save(key+'-input',returned),'reference':save(key+'-reference',reference),'target':save(key+'-target',zero),'echo':save(key+'-echo',returned)})
manifest={'rate':48000,'captureSha256':sha(capture/'browser-return.wav'),'referenceSha256':sha(capture/'browser-reference.wav'),'desiredSha256':sha(desired_path),'preparerSha256':sha(Path(__file__)),'cases':cases,'boundary':'One actual local browser RTP/Opus echo recording, desired voice and disappearance constructed AFTER decoding. Desired speech did not pass through RTP. Scales are attenuated normal speech, not physical whispers. No microphone or app integration.'}
(out/'cases.json').write_text(json.dumps(manifest,indent=2),encoding='utf-8');print(len(cases),'browser decoder-output test scenes created')
