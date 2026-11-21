"""Fixed self-evidence diagnostic, not calibrated acceptance or a new filter."""
import hashlib,importlib.util,json
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');source=base/'voice-noise-component-post-20261023';root=base/'voice-component-evidence-20261023';root.mkdir()
load=lambda p:json.loads(p.read_text());sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
plan=dict(estimatedNoisePowerFraction=.5,temporalWindow='Fine FFT frame source support, evaluated at event plus/minus10ms.',
    scope='Known16 only. This fixed diagnostic checks whether the new component estimator contains complementary event evidence. No threshold sweep, new audio, training, or calibrated probability claim.')
(root/'plan-before-processing.json').write_text(json.dumps(plan,indent=2))
spec=importlib.util.spec_from_file_location('component',base/'voice-noise-component-20261023/noise-component-model.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);torch.set_num_threads(2)
manifest=load(source/'screen/cases.json');quality=load(source/'screen-results.json');rows=[];events=[]
for scene in manifest['cases']:
    raw,sr=sf.read(scene['input'],dtype='float32');assert sr==48000
    with torch.no_grad():spectrum=m.spectrum(torch.from_numpy(np.pad(raw,(0,960)))[None])
    masks=np.fromfile(scene['componentMaskFile'],dtype='float32').reshape(1,scene['componentMaskFrames'],257,2)
    with torch.no_grad():noise=m.component(spectrum,torch.from_numpy(masks));power=spectrum.square().sum(-1).sum(-1);ratio=(noise.square().sum(-1).sum(-1)/power.clamp_min(1e-20))[0].numpy()
    centers=np.arange(len(ratio))*240-48;indices=(centers>=144000)&(centers<336000)
    row=dict(id=scene['id'],kind=scene['kind'],maximumSpeechEstimatedNoiseFraction=float(ratio[indices].max()),framesAtFixedHalf=int(np.sum(ratio[indices]>.5)));rows.append(row)
    for event in [r for r in quality['events']if r['id']==scene['id']]:
        selection=abs(centers-event['event'])<=480;events.append(dict(id=scene['id'],event=event['event'],maxEstimatedNoiseFraction=float(ratio[selection].max())))
summary=dict(cleanFalsePositiveFrames=sum(r['framesAtFixedHalf']for r in rows if r['kind']=='control'),speechEvents=len(events),eventsAtFixedHalf=sum(r['maxEstimatedNoiseFraction']>.5 for r in events))
(root/'results.json').write_text(json.dumps(dict(summary=summary,rows=rows,events=events,planSha256=sha(root/'plan-before-processing.json'),scope=plan['scope']),indent=2));print(json.dumps(dict(summary=summary,clean=[r for r in rows if r['kind']=='control']),indent=2))
