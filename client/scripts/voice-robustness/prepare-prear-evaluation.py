"""Bounded raw impulse repair before the unchanged accepted neural model."""
import hashlib,importlib.util,json,shutil,time
from pathlib import Path
import numpy as np
import soundfile as sf

repo=Path('D:/RuDiscord_test');base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
root=base/'voice-spectral-prear-20261023';root.mkdir();corpus=root/'screen';corpus.mkdir();out=root/'preprocessed';out.mkdir()
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
helper=repo/'smartnet/demo/short_ar_repair.py'
spec=importlib.util.spec_from_file_location('raw_ar',helper);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
detector=base/'voice-spectral-click-detector-20261023';detector_plan=load(detector/'training-result.json')
primary=repo/'output/voice-quiet-click-repair-v2-20261021/encoder-1600.onnx'
assert sha(primary)=='622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13'
plan=dict(decisionThreshold=.5,innovationThreshold=3,maximumHoleSamples=240,pitchPrediction=True,
    repairBlend=.75,projection='Each raw output constrained between original sample and quarter of original sample; preserves sign, never amplifies or exceeds12.04dB attenuation.',
    mainModelSha256=sha(primary),detectorSha256=detector_plan['onnxSha256'],helperSha256=sha(helper),scriptSha256=sha(Path(__file__)),
    lookahead='Detector10ms; raw LPC conservative304 future samples relative to each5ms frame start. No real-time integration or scheduling proof.',
    scope='Single exploratory branch, public exposed16. No original/clean targets in inference. No training. All thresholds fixed before this run; original speech/click/pauses quality gates retained.')
(root/'plan-before-processing.json').write_text(json.dumps(plan,indent=2))
for source in [Path(__file__),helper]:shutil.copyfile(source,root/source.name)
manifest=load(base/'voice-overlap-decoder-20261022/screen/cases.json');detector_rows={r['id']:r for r in load(detector/'screen-results.json')['rows']};rows=[]
for scene in manifest['cases']:
    ident=scene['id'];path=Path(scene['input']);raw,sr=sf.read(path,dtype='float32');assert sr==48000 and len(raw)==480000
    probabilities=detector/'screen'/(ident+'-probabilities.f32');assert sha(probabilities)==detector_rows[ident]['probabilitiesSha256']
    probability=np.fromfile(probabilities,dtype='float32');assert len(probability)==len(raw)
    if np.any(probability>=.5):
        plans=module.prepare(raw,pitch=True)
        restricted=[(at,a,np.where(probability[at:at+len(innovation)]>=.5,innovation,0),scale)for at,a,innovation,scale in plans]
        prediction,holes=module.repair(raw,restricted,threshold=3,max_hole=240,blend=.75)
        output=np.clip(prediction,np.minimum(raw*.25,raw),np.maximum(raw*.25,raw))
    else:output=raw.copy();holes=[]
    assert np.all(abs(output)<=abs(raw)) and np.isfinite(output).all()
    assert np.all(output[raw==0]==0)
    destination=out/(ident+'.wav');sf.write(destination,output,48000,subtype='FLOAT')
    scene['originalInput']=str(path);scene['originalInputSha256']=sha(path);scene['input']=str(destination)
    row=dict(id=ident,changedSamples=int(np.sum(output!=raw)),originalInputSha256=sha(path),processedInputSha256=sha(destination),holes=len(holes));rows.append(row);print(json.dumps(row),flush=True)
(corpus/'cases.json').write_text(json.dumps(manifest,indent=2));(root/'preprocessing-results.json').write_text(json.dumps(dict(rows=rows),indent=2))
(root/'training-result.json').write_text(json.dumps(dict(onnxSha256=detector_plan['onnxSha256'],runtimeMainModelSha256=sha(primary),
    scope='No training, classifier+bounded raw AR followed by original accepted main model in existing WASM runner. Auxiliary may differ on changed raw inputs, not on untouched controls.'),indent=2))
print('PREPARATION COMPLETE',flush=True)
