import hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
root=Path(__file__).resolve().parents[3];capture=root/'output/playwright/voice-chain-20261019-room';out=root/'output/voice-quiet-20261019/replay-fixtures';out.mkdir(parents=True,exist_ok=True)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
meta=json.loads((capture/'chain-metadata.json').read_text(encoding='utf-8'));n=960000
near,sr=sf.read(capture/'echo-filter.wav',dtype='float32');raw,_=sf.read(capture/'microphone-mix.wav',dtype='float32');target,_=sf.read(capture/'desired-target.wav',dtype='float32');removed=np.zeros(n,dtype='float32');removed[480:]=raw[:n-480];removed-=near[:n]
for name,x in [('near',near[:n]),('removed',removed),('target',target[:n])]:sf.write(out/(name+'.wav'),x,sr,subtype='FLOAT')
(out/'config.json').write_text(json.dumps({'prefix':meta['captureStartFrame']-meta['chain']['stats']['sourceOriginFrame'],'oldCapture':str(capture),'oldMetadataSha256':sha(capture/'chain-metadata.json'),'inputs':{n:sha(out/(n+'.wav'))for n in ['near','removed','target']},'boundary':'Exact previously captured public inputs, no personal recording.'},indent=2),encoding='utf-8')
