"""Same source clocks and one gain for A/B/C. Never normalize branches separately."""
import hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
root=Path(__file__).resolve().parents[3];folder=root/'output/playwright/voice-quiet-20261019-runtime/replay';out=root/'output/voice-quiet-20261019/listening';out.mkdir(exist_ok=True)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
target,_=sf.read(root/'output/playwright/voice-chain-20261019-room/desired-target.wav',dtype='float32');baseline,_=sf.read(folder/'baseline-aligned.wav',dtype='float32');protected,_=sf.read(folder/'protected-aligned.wav',dtype='float32')
start,end=16,20;signals={'A-before':baseline[start*48000:end*48000],'B-protected':protected[start*48000:end*48000],'C-target':target[start*48000:end*48000]};gain=min(40,.9/max(np.max(abs(x))for x in signals.values()));files={}
for name,x in signals.items():
 file=out/('quiet-room-'+name+'.wav');sf.write(file,x*gain,48000,subtype='PCM_24');files[file.name]=sha(file)
(out/'examples.json').write_text(json.dumps({'startSeconds':start,'endSeconds':end,'commonGain':float(gain),'files':files,'inputFiles':{str(p):sha(p)for p in [folder/'baseline-aligned.wav',folder/'protected-aligned.wav',root/'output/playwright/voice-chain-20261019-room/desired-target.wav']},'boundary':'A and B are actual pre-encoder browser Worklet outputs with declared fixed clocks. C is the original clean public desired speech. Shared gain, no time fitting, EQ or separate normalization. Development case selected before current guard, not independent validation.'},indent=2),encoding='utf-8')
print(json.dumps({'commonGain':float(gain),'files':list(files)}))
