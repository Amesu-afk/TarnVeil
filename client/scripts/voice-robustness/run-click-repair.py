"""Blind, scale-relative high-band impulse repair; no source event times used."""
import argparse,hashlib,json,sys,struct
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--corpus',required=True);p.add_argument('--base-model',default='smartnet-v5');p.add_argument('--output-name',default='smartnet-v5-ar8');a=p.parse_args()
root=Path(__file__).resolve().parents[3];sys.path.insert(0,str(root/'smartnet/demo'))
from short_ar_repair import prepare,repair
from oracle_short_repair import highpass
corpus=Path(a.corpus).resolve();folder=corpus/a.output_name;folder.mkdir(parents=True,exist_ok=True)
manifest=json.loads((corpus/'cases.json').read_text('utf-8'));base=json.loads((corpus/a.base_model/'run.json').read_text('utf-8'))
digest=lambda p:hashlib.sha256(Path(p).read_bytes()).hexdigest()
identity={'model':a.output_name,'baseModel':a.base_model,'baseRunSha256':digest(corpus/a.base_model/'run.json'),'corpusSha256':digest(corpus/'cases.json'),'arSha256':digest(root/'smartnet/demo/short_ar_repair.py'),'filterSha256':digest(root/'smartnet/demo/oracle_short_repair.py'),'runnerSha256':digest(__file__),'threshold':8.,'maxHoleSamples':48,'blend':.5,'futureSamplesBound':267}
progress=folder/'progress.json';rows=[]
if progress.exists():
    saved=json.loads(progress.read_text());assert saved['identity']==identity,'Changed repair identity';rows=saved['rows']
    for r in rows:assert digest(folder/(r['id']+'.wav'))==r['sha256']
done={r['id'] for r in rows}
for scene in manifest['cases']:
    key=scene['id']
    if key in done:continue
    source=corpus/a.base_model/(key+'.wav');x,sr=sf.read(source,dtype='float32');assert sr==48000
    expected=next(r['sha256'] for r in base['rows'] if r['id']==key);assert digest(source)==expected
    high=highpass(x);plans=prepare(high,pitch=True);fixed,events=repair(high,plans,threshold=8.,max_hole=48,blend=.5)
    y=(x+fixed-high).astype('<f4');assert np.isfinite(y).all() and abs(y).max()<1
    # Deterministic float WAV; no timestamp-bearing PEAK chunk.
    body=y.tobytes();header=struct.pack('<4sI4s4sIHHIIHH4sI',b'RIFF',36+len(body),b'WAVE',b'fmt ',16,3,1,sr,sr*4,4,32,b'data',len(body))
    target=folder/(key+'.wav');temp=folder/(key+'.wav.tmp');temp.write_bytes(header+body);temp.replace(target)
    rows.append({'id':key,'kind':scene['kind'],'baseSha256':expected,'events':len(events),'changedSamples':sum(end-start for start,end in events),'sha256':digest(target)})
    tmp=progress.with_suffix('.tmp');tmp.write_text(json.dumps({'identity':identity,'rows':rows},indent=2));tmp.replace(progress)
    print(json.dumps(rows[-1]),flush=True)
(folder/'run.json').write_text(json.dumps({**identity,'boundary':'Offline post-process of model output, no clean target or noise event annotations available to detector. Requires bounded future samples; no live audio integration.','rows':rows},indent=2),encoding='utf-8')
