"""Matched-level listening excerpts; no per-variant normalization."""
import argparse,json,hashlib,struct
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--output',required=True);a=p.parse_args();out=Path(a.output).resolve();folder=out/'listening';folder.mkdir(exist_ok=True)
def read(path):
    x,sr=sf.read(path,dtype='float32');assert sr==48000;return x
def save(name,x):
    body=np.asarray(x,dtype='<f4').tobytes();assert abs(x).max()<1 and np.isfinite(x).all()
    header=struct.pack('<4sI4s4sIHHIIHH4sI',b'RIFF',36+len(body),b'WAVE',b'fmt ',16,3,1,48000,192000,4,32,b'data',len(body))
    (folder/(name+'.wav')).write_bytes(header+body)
    return hashlib.sha256(header+body).hexdigest()
click=out/'click-holdout/click';scores=json.loads((click/'results-smartnet-v5.json').read_text('utf-8'))
normal=[c for c in scores['comparison'] if c['kind']=='mixture' and c['attenuationDb']==0]
normal.sort(key=lambda c:c['eventErrorRmsReductionDbDelta'])
representative=normal[len(normal)//2]['id'];worst=min(normal,key=lambda c:c['eventErrorPeakReductionDbDelta'])['id']
sl=slice(3*48000,7*48000)
hashes={}
hashes['A']=save('A',read(click/'smartnet-v5'/(representative+'.wav'))[sl])
hashes['B']=save('B',read(click/'smartnet-v54-psa'/(representative+'.wav'))[sl])
hashes['click-worst-current']=save('click-worst-current',read(click/'smartnet-v54-psa'/(worst+'.wav'))[sl])
hashes['click-worst-v5']=save('click-worst-v5',read(click/'smartnet-v5'/(worst+'.wav'))[sl])
echo=out/'holdout/echo';key='p231-from-p232-direct-80ms';sl=slice(6*48000,10*48000)
hashes['echo-before']=save('echo-before',read(echo/(key+'-input.wav'))[sl])
hashes['echo-after']=save('echo-after',read(echo/'linear-reference-v3'/(key+'.wav'))[sl])
meta={'representativeClickCase':representative,'selection':'Median normal-level event RMS improvement on added-speaker/noise corpus; not selected as best case','blindMapping':{'A':'smartnet-v5','B':'smartnet-v54-psa'},'worstClickPeakCase':worst,'echoCase':key,'playbackGain':1,'normalization':False,'hashes':hashes}
(folder/'metadata.json').write_text(json.dumps(meta,indent=2),encoding='utf-8');print(json.dumps(meta,indent=2))
