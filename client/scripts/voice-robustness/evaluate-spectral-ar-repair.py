"""Exploratory standard-threshold detection plus existing short-hole repair.

The classifier's strict .99 acceptance failure is retained. This separate audio
experiment uses .5 prospectively, then applies the original full quality gates.
Known development is not a final holdout or independent threshold validation.
"""
import argparse,hashlib,importlib.util,json,shutil,time
from pathlib import Path
import numpy as np
import soundfile as sf

repo=Path('D:/RuDiscord_test');base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
parser=argparse.ArgumentParser();parser.add_argument('--wide',action='store_true');args=parser.parse_args()
detector=base/'voice-spectral-click-detector-20261023'
root=base/('voice-spectral-ar-wide-20261023'if args.wide else'voice-spectral-ar-repair-20261023');root.mkdir()
threshold,maximum_hole,blend=(3,240,.75)if args.wide else(6,48,1)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
helper=repo/'smartnet/demo/short_ar_repair.py'
spec=importlib.util.spec_from_file_location('short_repair',helper);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
model=load(detector/'training-result.json');assert sha(detector/'detector-8000.onnx')==model['onnxSha256']
plan=dict(detectorOnnxSha256=model['onnxSha256'],detectorScreenSha256=sha(detector/'screen-results.json'),
    helperSha256=sha(helper),scriptSha256=sha(Path(__file__)),decisionThreshold=.5,
    innovationThreshold=threshold,maximumHoleSamples=maximum_hole,pitchPrediction=True,repairBlend=blend,
    interpretation='Exploratory audio candidate on exposed16 after classifier diagnostics. Not a classifier acceptance or fresh validation. Strict .99 classifier failure retained. No clean reference in inference.',
    oldFutureMetadataCorrection='First narrow plan understated repair support by at most3 samples; declare conservative304 samples from5ms frame start. Weights, source clocks and results unchanged.',
    scope='Accepted WASM PCM plus frozen raw spectral-detector probabilities and existing short-hole LPC. Original model/quiet guard unchanged. Detector10ms lookahead; LPC uses at most304 future samples from its5ms frame start. Native offline only.')
(root/'plan-before-processing.json').write_text(json.dumps(plan,indent=2))
for source in [Path(__file__),helper]:shutil.copyfile(source,root/source.name)
manifest=load(base/'voice-overlap-decoder-20261022/screen/cases.json')
corpus=root/'screen';corpus.mkdir();(corpus/'cases.json').write_text(json.dumps(manifest,indent=2))
out=corpus/'detector-ar';out.mkdir();rows=[]
detector_rows={r['id']:r for r in load(detector/'screen-results.json')['rows']}
for scene in manifest['cases']:
    started=time.monotonic();ident=scene['id'];baseline=Path(scene['baselineFile'])
    assert sha(baseline)==scene['baselineRecord']['sha256']
    raw,sr=sf.read(baseline,dtype='float32');assert sr==48000 and len(raw)==480000
    path=detector/'screen'/(ident+'-probabilities.f32');assert sha(path)==detector_rows[ident]['probabilitiesSha256']
    probability=np.fromfile(path,dtype='float32');assert len(probability)==len(raw)
    if np.any(probability>=.5):
        plans=module.prepare(raw,pitch=True)
        restricted=[(at,a,np.where(probability[at:at+len(innovation)]>=.5,innovation,0),scale)for at,a,innovation,scale in plans]
        output,events=module.repair(raw,restricted,threshold=threshold,max_hole=maximum_hole,blend=blend)
    else:output=raw.copy();events=[]
    assert np.isfinite(output).all();output_path=out/(ident+'.wav');sf.write(output_path,output,48000,subtype='FLOAT')
    side=scene['baselineRecord'].get('speechFile');speech={}
    if side:
        p=out/(ident+'-speech.json');p.write_bytes((baseline.parent/side).read_bytes());speech=dict(speechFile=p.name,speechSha256=sha(p))
    row=dict(id=ident,inputSha256=sha(Path(scene['input'])),sha256=sha(output_path),baselineSha256=sha(baseline),
        changedSamples=int(np.sum(raw!=output)),repairHoles=events,seconds=time.monotonic()-started,**speech)
    rows.append(row);print(json.dumps(dict(id=ident,changedSamples=row['changedSamples'],holes=len(events))),flush=True)
(out/'run.json').write_text(json.dumps(dict(modelSha256=model['onnxSha256'],corpusSha256=sha(corpus/'cases.json'),
    profile='protect12-bounded-v1',complete=True,rows=rows,scope=plan['scope']),indent=2))
(root/'training-result.json').write_text(json.dumps(dict(onnxSha256=model['onnxSha256'],frozenEncoderMemoryAndAuxiliaryExact=True,
    scope='No new training. Fixed detector plus separately frozen deterministic AR repair; main PCM/speech metadata reused exactly.'),indent=2))
print('PROCESSING COMPLETE',flush=True)
