"""Remove the failed self-evidence application from the same frozen correction."""
import hashlib,json,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
source=base/'voice-noise-component-tail-post-20261023';root=base/'voice-noise-component-tail-restricted-20261023';root.mkdir();corpus=root/'screen';corpus.mkdir();out=corpus/'component-post';out.mkdir()
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
manifest=load(source/'screen/cases.json');run=load(source/'screen/component-post/run.json');training=load(source/'training-result.json')
plan=dict(scriptSha256=sha(Path(__file__)),sourceRunSha256=sha(source/'screen/component-post/run.json'),
    operation='A+(tailCandidate-A)*frozenOriginalEventGate; gate0.5/ramp120samples/nohold, no component self-evidence outside this original gate.',
    scope='Prospective restriction of the same bounded correction after self-only application damaged a quiet onset. Same weights/probabilities and source clocks, no new inference, fit or capture. It is a post-projection restriction, not claimed identical to an earlier pre-projection gating algorithm. All original plus whole-event/short-speech goals retained.')
(root/'plan-before-processing.json').write_text(json.dumps(plan,indent=2));shutil.copyfile(Path(__file__),root/Path(__file__).name)
rows=[]
for scene in manifest['cases']:
    ident=scene['id'];record=next(r for r in run['rows']if r['id']==ident);path=source/'screen/component-post'/(ident+'.wav');assert sha(path)==record['sha256']
    a,sr=sf.read(scene['baselineFile'],dtype='float32');tail,_=sf.read(path,dtype='float32');assert sr==48000
    gp=base/'voice-noise-component-post-20261023/component-cache'/(ident+'-gate.f32');gate=np.fromfile(gp,dtype='float32');assert len(gate)==len(a)and np.min(gate)>=0 and np.max(gate)<=1
    output=(a.astype('float64')+(tail.astype('float64')-a)*gate).astype('float32');assert np.all(abs(output)<=abs(a))
    destination=out/(ident+'.wav');sf.write(destination,output,48000,subtype='FLOAT')
    sp=source/'screen/component-post'/record['speechFile'];assert sha(sp)==record['speechSha256'];(out/record['speechFile']).write_bytes(sp.read_bytes())
    row=dict(record,sha256=sha(destination),changedSamples=int(np.sum(a!=output)),restrictionGateSha256=sha(gp));rows.append(row)
(corpus/'cases.json').write_text(json.dumps(manifest,indent=2));(out/'run.json').write_text(json.dumps(dict(run,corpusSha256=sha(corpus/'cases.json'),rows=rows,restriction=plan['operation']),indent=2))
(root/'training-result.json').write_text(json.dumps(training,indent=2));print(json.dumps(dict(scenes=len(rows),root=str(root))))
