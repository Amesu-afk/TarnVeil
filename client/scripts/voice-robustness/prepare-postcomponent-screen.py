"""Move the same frozen noise estimate after unchanged main/quiet-guard spectra."""
import argparse,hashlib,importlib.util,json,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import onnxruntime as ort
repo=Path('D:/RuDiscord_test');base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
parser=argparse.ArgumentParser();parser.add_argument('--tail',action='store_true');args=parser.parse_args()
model_root=base/('voice-noise-component-tail-20261023'if args.tail else'voice-noise-component-20261023')
root=base/('voice-noise-component-tail-post-20261023'if args.tail else'voice-noise-component-post-20261023');root.mkdir();corpus=root/'screen';corpus.mkdir();cache=root/'component-cache';cache.mkdir()
stem='component-4000'if args.tail else'component-2000'
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
training=load(model_root/'training-result.json');source=load(base/'voice-noise-component-20261023/screen/cases.json')
spec=importlib.util.spec_from_file_location('frozen_component',model_root/'noise-component-model.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
torch.set_num_threads(2);model=module.NoiseComponent().eval();model.load_state_dict(torch.load(model_root/(stem+'.pt'),map_location='cpu',weights_only=True))
options=ort.SessionOptions();options.intra_op_num_threads=1;options.inter_op_num_threads=1
session=ort.InferenceSession(str(model_root/(stem+'.onnx')),options,providers=['CPUExecutionProvider'])
test=np.random.default_rng(2026102312).normal(0,.2,(1,4,257,20)).astype('float32');parts=[];state=model.initial_state().numpy()
with torch.no_grad():expected=model(torch.from_numpy(test),model.initial_state())[0].numpy()
for at in range(0,20,2):m,state=session.run(None,dict(features=test[...,at:at+2].copy(),hidden=state));parts.append(m)
maximum=float(abs(np.concatenate(parts,axis=1)-expected).max());assert maximum<1e-5
(root/'export-checks.json').write_text(json.dumps(dict(wholePytorchVsStreamingOnnxMaxDifference=maximum,componentModelSha256=training['onnxSha256']),indent=2))
plan=dict(componentOnnxSha256=training['onnxSha256'],scriptSha256=sha(Path(__file__)),
    mainModelSha256=training['runtimeMainModelSha256'],threshold=.5,rampSamples=120,postHoldSamples=0,
    componentSelfEvidencePowerFraction=.5 if args.tail else None,
    coefficientApplication='Complex estimated N/X multiplied by the current protected main-model spectrum. Both branches use the same unchanged NN state, probabilities and quiet guard. Independent synthesis of this estimated surviving component.',
    pcmBound='Subtract estimated component times source-clock event gate. Project result between original signed sample and quarter original signed sample. No sample amplification, sign inversion, or event-wide mute.',
    reason='Pre-model component branch changed downstream mask/state and amplified one pause. This prospective branch never changes main input or state; pause peak cannot increase under the final PCM projection.',
    extraMixtureShortGate=dict(worst100msErrorRegressionMaxDb=1,minimumTargetRmsDbfs=-90),
    boundary='Same16 known public development, one frozen component model/detector, no holdout/capture. Tail model was trained with local spectral/10ms energy objectives and paired-clean frame protection; union with component self-evidence is prospective, not a calibrated probability. Offline tests only; additional FFT and classifier future support require separate realtime validation.')
(root/'plan-before-processing.json').write_text(json.dumps(plan,indent=2));shutil.copyfile(Path(__file__),root/Path(__file__).name)
def envelope(keep):
    gate=keep.astype('float32');d=np.diff(np.r_[False,keep,False].astype('int8'))
    for start,end in zip(np.flatnonzero(d==1),np.flatnonzero(d==-1)):
        lo=max(0,start-120);hi=min(len(keep),end+120)
        gate[lo:start]=np.maximum(gate[lo:start],np.linspace(0,1,start-lo,endpoint=False))
        gate[end:hi]=np.maximum(gate[end:hi],np.linspace(1,0,hi-end,endpoint=False))
    return gate
for scene in source['cases']:
    ident=scene['id'];scene['input']=scene['originalInput'];assert sha(Path(scene['input']))==scene['originalInputSha256']
    raw,sr=sf.read(scene['input'],dtype='float32');assert sr==48000
    probability=np.fromfile(base/'voice-spectral-click-detector-20261023/screen'/(ident+'-probabilities.f32'),dtype='float32')
    keep=probability>=.5;event_samples=int(np.sum(keep))
    with torch.no_grad():spectrum=module.spectrum(torch.from_numpy(np.pad(raw,(0,960)))[None]);features=module.features(spectrum).numpy()
    parts=[];hidden=model.initial_state().numpy()
    for at in range(0,features.shape[-1],2):
        m,hidden=session.run(None,dict(features=features[...,at:at+2].copy(),hidden=hidden));parts.append(m)
    masks=np.concatenate(parts,axis=1)[0]
    if args.tail:
        with torch.no_grad():
            estimate=module.component(spectrum,torch.from_numpy(masks)[None]);power=spectrum.square().sum(-1).sum(-1)
            fraction=(estimate.square().sum(-1).sum(-1)/power.clamp_min(1e-20))[0].numpy()
        for frame in np.flatnonzero(fraction>.5):
            lo=max(0,int(frame)*240-288);hi=min(len(raw),int(frame)*240+192)
            if hi>lo:keep[lo:hi]=True
    gate=envelope(keep)
    mp=cache/(ident+'-mask.f32');gp=cache/(ident+'-gate.f32');masks.astype('float32').tofile(mp);gate.tofile(gp)
    scene.update(componentMaskFile=str(mp),componentMaskSha256=sha(mp),componentMaskFrames=len(masks),gateFile=str(gp),gateSha256=sha(gp))
    print(json.dumps(dict(id=ident,maskFrames=len(masks),eventSamples=event_samples,gateSamples=int(np.sum(gate>0)))),flush=True)
(corpus/'cases.json').write_text(json.dumps(source,indent=2));(root/'training-result.json').write_text(json.dumps(dict(onnxSha256=training['onnxSha256'],runtimeMainModelSha256=training['runtimeMainModelSha256'],frozenEncoderMemoryAndAuxiliaryExact=True,
    scope='Same frozen estimator moved after main spectra, no training. Main weights/input/state/auxiliary/quiet guard identical to current production baseline.'),indent=2))
print('POST-COMPONENT MASKS READY',flush=True)
