"""Two real Opus encode/decode passes, without a browser/network claim."""
import argparse,io,json,struct,hashlib
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--source',required=True);p.add_argument('--output',required=True);a=p.parse_args()
source=Path(a.source).resolve();out=Path(a.output).resolve()/'echo';out.mkdir(parents=True,exist_ok=True)
if (out/'cases.json').exists():raise RuntimeError('Codec corpus already exists; choose a new output directory')
manifest=json.loads((source/'cases.json').read_text('utf-8'));rate=48000
def read(path):
    x,sr=sf.read(path,dtype='float32');assert sr==rate;return x
def opus(x):
    b=io.BytesIO();sf.write(b,x,rate,format='OGG',subtype='OPUS');b.seek(0)
    y,sr=sf.read(b,dtype='float32');assert sr==rate and len(x)==len(y) and np.isfinite(y).all();return y
def save(name,x):
    x=np.asarray(x,dtype='<f4');assert np.isfinite(x).all() and abs(x).max()<1
    body=x.tobytes();header=struct.pack('<4sI4s4sIHHIIHH4sI',b'RIFF',36+len(body),b'WAVE',b'fmt ',16,3,1,rate,rate*4,4,32,b'data',len(body))
    (out/(name+'.wav')).write_bytes(header+body)
rows=[]
for scene in manifest['cases']:
    if scene['condition']!='no-echo':continue
    reference=read(source/scene['reference']);playback=opus(reference);target=read(source/scene['target']);encoded_target=opus(target)
    for condition in ['opus-no-echo','opus-direct','opus-room','opus-disappears']:
        echo=np.zeros_like(reference)
        if condition!='opus-no-echo':
            delay=5760 if condition!='opus-room' else 11520
            filtered=playback.copy()
            if condition=='opus-room':
                filtered=np.convolve(filtered,np.array([.65,.22,.09,.04],dtype=np.float32),mode='full')[:len(filtered)]
                for n,g in [(672,.1),(2256,-.06),(4800,.03)]:filtered[n:]+=playback[:-n]*g
            echo[delay:]=filtered[:-delay]*.3
            if condition=='opus-disappears':echo[10*rate:]=0
        capture=opus(target+echo)
        key=f"{scene['referenceSpeaker']}-from-{scene['desiredSpeaker']}-{condition}"
        save(key+'-reference',reference);save(key+'-input',capture);save(key+'-target',encoded_target);save(key+'-echo',capture-encoded_target)
        rows.append({'id':key,'condition':condition,'referenceSpeaker':scene['referenceSpeaker'],'desiredSpeaker':scene['desiredSpeaker'],'input':key+'-input.wav','reference':key+'-reference.wav','target':key+'-target.wav','echo':key+'-echo.wav','targetBoundary':'Opus(target) counterfactual; Opus(target+echo)-Opus(target) includes codec interaction and is not a uniquely isolated echo'})
result={'cases':rows,'rate':rate,'sourceCorpusSha256':hashlib.sha256((source/'cases.json').read_bytes()).hexdigest(),'libsndfile':sf.__libsndfile_version__,'soundfile':sf.__version__,'codec':'OGG Opus via libsndfile defaults, two separate codec instances; bitrate not controlled','boundary':'Recorded corpus speech, real offline Opus codec passes, synthetic echo paths; no RTP, packet loss, jitter, AEC, AGC or device/network validation. No personal enrollment.'}
(out/'cases.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
print(json.dumps({'codecScenes':len(rows),'speakers':len(rows)//4,'codec':'OPUS','libsndfile':sf.__libsndfile_version__}))
