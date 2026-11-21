"""Score synchronous pre-encoder taps; keep independent RTP playout separate."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--capture',required=True);a=p.parse_args();folder=Path(a.capture).resolve()
def read(name):
    x,sr=sf.read(folder/(name+'.wav'),dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
sha=lambda path:hashlib.sha256(path.read_bytes()).hexdigest()
r=read('friend-reference');x=read('friend-raw');y=read('friend-processed');s=read('friend-target');assert len(r)==len(x)==len(y)==len(s)
metadata=json.loads((folder/'sender-metadata.json').read_text('utf-8'));assert metadata['filterStats']['state']=='active'
def rms(a):return float(np.sqrt(np.mean(a*a)))
def db(v):return float(20*np.log10(max(v,1e-12)))
windows=[]
for label,start,end in [('echo-only',3,5.5),('double-talk',6.5,13.5),('echo-only-late',14.5,16.5),('double-talk-late',17.5,19.5)]:
    sl=slice(int(start*48000),int(end*48000));target=s[sl];before=x[sl]-target;after=y[sl]-target
    gain=float(np.dot(target,y[sl])/max(np.dot(target,target),1e-24)) if rms(target)>1e-10 else None
    windows.append({'label':label,'start':start,'end':end,'inputErrorRms':rms(before),'outputErrorRms':rms(after),'totalErrorImprovementDb':db(rms(before))-db(rms(after)) if rms(before)>1e-10 else None,'projectedVoiceGainDb':db(abs(gain)) if gain is not None else None})
caller=[]
for start,end in [(3,5.5),(14.5,16.5)]:
    sl=slice(int(start*48000),int(end*48000));raw=read('caller-raw')[sl];processed=read('caller-processed')[sl];target=read('caller-target')[sl]
    # These broad windows are far from desired speech transitions. Reject a
    # non-silent control; do not sample-align unrelated decoder clock warps.
    if rms(target)>1e-5:continue
    caller.append({'start':start,'end':end,'rawRms':rms(raw),'processedRms':rms(processed),'targetRms':rms(target),'echoOnlyReductionDb':db(rms(raw))-db(rms(processed))})
result={'metricSha256':sha(Path(__file__)),'provenanceSha256':sha(folder/'served-source.json'),'metadataSha256':sha(folder/'sender-metadata.json'),'files':{path.name:sha(path) for path in folder.glob('*.wav')},'declaredWorkletDelaySamples':480,'noEchoSenderBitExact':bool(np.array_equal(x,y)) if metadata.get('echoProfile')=='no-echo' else None,'senderWindows':windows,'callerEchoOnlyWindows':caller,'boundary':'Sender taps are synchronous and already aligned by a fixed480sample dry/target delay, not by optimized per-scene target alignment. Total error includes residual echo AND desired voice distortion. Caller tracks have independent RTP decoder timing; only broad verified target-silent windows are compared by energy. One synthetic local path, not physical echo or production acceptance.'}
(folder/'sender-results.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps({key:result[key] for key in ['senderWindows','callerEchoOnlyWindows','boundary']},indent=2))
