"""Weak desired speech behind a louder return; no personal speaker fitting."""
import argparse,json,io,struct,hashlib
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--source',required=True);p.add_argument('--output',required=True);a=p.parse_args();source=Path(a.source).resolve();out=Path(a.output).resolve()/'echo';out.mkdir(parents=True,exist_ok=True)
if (out/'cases.json').exists():raise RuntimeError('Use a fresh output directory')
manifest=json.loads((source/'cases.json').read_text('utf-8'));rows=[]
def read(path):
    x,sr=sf.read(path,dtype='float32');assert sr==48000;return x
def opus(x):
    b=io.BytesIO();sf.write(b,x,48000,format='OGG',subtype='OPUS');b.seek(0);y,sr=sf.read(b,dtype='float32');assert sr==48000 and len(x)==len(y);return y
def save(name,x):
    body=np.asarray(x,dtype='<f4').tobytes();assert np.isfinite(x).all() and abs(x).max()<1
    header=struct.pack('<4sI4s4sIHHIIHH4sI',b'RIFF',36+len(body),b'WAVE',b'fmt ',16,3,1,48000,192000,4,32,b'data',len(body));(out/(name+'.wav')).write_bytes(header+body)
for scene in manifest['cases']:
    if scene['condition']!='no-echo':continue
    reference=read(source/scene['reference']);target=read(source/scene['target'])
    for coded in [False,True]:
        playback=opus(reference) if coded else reference
        for level in [0,.1,.03]:
            condition=('opus-' if coded else '')+('no-echo' if level==0 else 'weak-'+str(level))
            desired=target*(.1 if level==0 else level);echo=np.zeros_like(target)
            if level:echo[3840:]=playback[:-3840]*.3
            capture=opus(desired+echo) if coded else desired+echo
            clean=opus(desired) if coded else desired
            key=f"{scene['referenceSpeaker']}-from-{scene['desiredSpeaker']}-{condition}"
            for suffix,audio in [('reference',reference),('input',capture),('target',clean),('echo',capture-clean)]:save(key+'-'+suffix,audio)
            rows.append({'id':key,'condition':condition,'referenceSpeaker':scene['referenceSpeaker'],'desiredSpeaker':scene['desiredSpeaker'],'desiredScale':.1 if level==0 else level,'input':key+'-input.wav','reference':key+'-reference.wav','target':key+'-target.wav','echo':key+'-echo.wav'})
result={'cases':rows,'rate':48000,'sourceCorpusSha256':hashlib.sha256((source/'cases.json').read_bytes()).hexdigest(),'boundary':'Constructed weak double-talk from corpus voices; desired speech attenuated 20 or 30.5 dB while return unchanged. Includes real offline Opus passes, no physical call or packet loss.'}
(out/'cases.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps({'weakScenes':len(rows)}))
