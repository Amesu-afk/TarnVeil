"""Stream the frozen component estimator, then prepare unchanged-prod cascade."""
import hashlib,importlib.util,json,shutil,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import onnxruntime as ort
repo=Path('D:/RuDiscord_test');base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-noise-component-20261023'
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
training=load(root/'training-result.json');plan=load(root/'plan-before-training.json');assert sha(root/'component-2000.onnx')==training['onnxSha256']
spec=importlib.util.spec_from_file_location('frozen_noise_component',root/'noise-component-model.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
spec2=importlib.util.spec_from_file_location('fine_synthesis',repo/'client/scripts/voice-robustness/click_peak_loss.py');synth=importlib.util.module_from_spec(spec2);spec2.loader.exec_module(synth)
torch.set_num_threads(2);model=module.NoiseComponent().eval();model.load_state_dict(torch.load(root/'component-2000.pt',map_location='cpu',weights_only=True))
opts=ort.SessionOptions();opts.intra_op_num_threads=1;opts.inter_op_num_threads=1
session=ort.InferenceSession(str(root/'component-2000.onnx'),opts,providers=['CPUExecutionProvider'])
times=[]
def stream(features):
    h=model.initial_state().numpy();parts=[]
    for at in range(0,features.shape[-1],2):
        start=time.perf_counter();mask,h=session.run(None,dict(features=features[...,at:at+2].copy(),hidden=h));times.append((time.perf_counter()-start)*1000);parts.append(mask)
    return np.concatenate(parts,axis=1)
rng=np.random.default_rng(2026102308);test=rng.normal(0,.3,(1,4,257,20)).astype('float32')
with torch.no_grad():expected=model(torch.from_numpy(test),model.initial_state())[0].numpy()
maximum=float(abs(stream(test)-expected).max());assert maximum<1e-5
(root/'export-checks.json').write_text(json.dumps(dict(wholePytorchVsTwoFrameOnnxMaxDifference=maximum,
    architectureChecks=plan['architectureChecks'],scope='One fixed model, native CPU. Realtime chain adds two FFT synthesis stages plus10ms classifier lookahead; no zero-added-delay or browser deadline claim.'),indent=2))
corpus=root/'screen';corpus.mkdir();out=root/'preprocessed';out.mkdir();shutil.copyfile(Path(__file__),root/Path(__file__).name)
source_manifest=load(base/'voice-overlap-decoder-20261022/screen/cases.json')
prod_manifest=load(base/'voice-production-ab-20261023/cases.json');prod={r['id']:r for r in prod_manifest['cases']}
prod_reserve=load(base/'voice-production-ab-20261023/reserve/production-current/run.json')
detector=base/'voice-spectral-click-detector-20261023';detector_rows={r['id']:r for r in load(detector/'screen-results.json')['rows']}
protocol=dict(decisionThreshold=.5,componentRampSamples=120,postHoldSamples=0,
    sourceManifestSha256=sha(base/'voice-overlap-decoder-20261022/screen/cases.json'),
    baselineModelSha256=training['runtimeMainModelSha256'],scriptSha256=sha(Path(__file__)),
    scope='Known16. Target/scene event positions never used for processing. Estimated noise is subtracted only under frozen raw classifier evidence; no event-wide gain applied to raw speech. All original quality gates now compare to production, not previous repair1600.')
(root/'evaluation-before-processing.json').write_text(json.dumps(protocol,indent=2))
rows=[]
for scene in source_manifest['cases']:
    ident=scene['id'];ps=prod[ident];raw,sr=sf.read(scene['input'],dtype='float32');assert sr==48000 and len(raw)==480000
    probability_path=detector/'screen'/(ident+'-probabilities.f32');assert sha(probability_path)==detector_rows[ident]['probabilitiesSha256']
    p=np.fromfile(probability_path,dtype='float32');keep=p>=.5;delta=np.diff(np.r_[False,keep,False].astype('int8'));gate=keep.astype('float32')
    for start,end in zip(np.flatnonzero(delta==1),np.flatnonzero(delta==-1)):
        lo=max(0,start-120);hi=min(len(raw),end+120)
        gate[lo:start]=np.maximum(gate[lo:start],np.linspace(0,1,start-lo,endpoint=False))
        gate[end:hi]=np.maximum(gate[end:hi],np.linspace(1,0,hi-end,endpoint=False))
    if np.any(gate):
        with torch.no_grad():
            spectrum=module.spectrum(torch.from_numpy(np.pad(raw,(0,960)))[None]);features=module.features(spectrum).numpy()
            masks=stream(features);noise_spectrum=module.component(spectrum,torch.from_numpy(masks));estimate=synth.fine_synthesize(noise_spectrum)[0,304:304+len(raw)].numpy()
        output=raw-estimate*gate
    else:output=raw.copy()
    assert np.isfinite(output).all()and abs(output).max()<1
    path=out/(ident+'.wav');sf.write(path,output,48000,subtype='FLOAT')
    scene['originalInput']=scene['input'];scene['originalInputSha256']=sha(Path(scene['input']));scene['input']=str(path)
    if ps['group']=='development38':scene['baselineFile']=ps['productionFile'];scene['baselineRecord']=ps['productionRecord']
    else:
        scene['baselineFile']=str(base/'voice-production-ab-20261023/reserve/production-current'/(ident+'.wav'))
        scene['baselineRecord']=next(r for r in prod_reserve['rows']if r['id']==ident)
    row=dict(id=ident,originalInputSha256=scene['originalInputSha256'],processedInputSha256=sha(path),
        gateSamples=int(np.sum(gate>0)),changedSamples=int(np.sum(raw!=output)),correctionRms=float(np.sqrt(np.mean((raw-output).astype('float64')**2))))
    rows.append(row);print(json.dumps(row),flush=True)
(corpus/'cases.json').write_text(json.dumps(source_manifest,indent=2));(root/'preprocessing-results.json').write_text(json.dumps(dict(rows=rows,
    extraNativeModelStepP95Ms=float(np.percentile(times,95)),scope='Extra component model only; excludes FFT features, frozen classifier, base model, browser transfer/scheduling.'),indent=2))
print('SCREEN INPUTS READY',flush=True)
