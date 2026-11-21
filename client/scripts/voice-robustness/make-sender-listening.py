"""Actual caller RTP excerpts with one shared gain; preserve source hashes."""
import argparse,hashlib,json,struct
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--capture',required=True);p.add_argument('--output',required=True);a=p.parse_args();folder=Path(a.capture).resolve();out=Path(a.output).resolve();out.mkdir(parents=True,exist_ok=True)
sha=lambda path:hashlib.sha256(path.read_bytes()).hexdigest()
scores=json.loads((folder/'sender-results.json').read_text('utf-8'));sl=slice(int(6.5*48000),int(10.5*48000));clips={}
for label,name in [('A','caller-raw'),('B','caller-processed'),('target','caller-target')]:
    path=folder/(name+'.wav');assert sha(path)==scores['files'][path.name];x,sr=sf.read(path,dtype='float32');assert sr==48000;clips[label]=x[sl]
gain=min(12.,.9/max(float(abs(x).max()) for x in clips.values()));hashes={}
for label,x in clips.items():
    data=np.asarray(x*gain,dtype='<f4').tobytes();header=struct.pack('<4sI4s4sIHHIIHH4sI',b'RIFF',36+len(data),b'WAVE',b'fmt ',16,3,1,48000,192000,4,32,b'data',len(data));path=out/('sender-'+label+'.wav');path.write_bytes(header+data);hashes[label]=sha(path)
metadata={'capture':str(folder),'scoreSha256':sha(folder/'sender-results.json'),'mapping':{'A':'Raw return through Opus','B':'Sender-side AEC before return Opus','target':'Desired voice encoded separately, a listening reference, not an aligned separated component'},'startSeconds':6.5,'endSeconds':10.5,'sharedGain':gain,'perClipNormalization':False,'hashes':hashes,'boundary':'Public digital echo/voice fixture through local browser RTP. Independent decoder playout timing. One selected direct-return example, not physical microphone or general listening acceptance.'}
(out/'sender-listening-metadata.json').write_text(json.dumps(metadata,indent=2),encoding='utf-8');print(json.dumps(metadata,indent=2))
