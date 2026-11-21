"""One fixed small-set learning test with explicit silence supervision, full carried state."""
import hashlib,importlib.util,json,shutil,sys,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
import onnxruntime as ort
from safe_projection_loss import objectives,feasible_target,applied_gain
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-learnability-v1-20261023';scripts=Path(__file__).parent
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
assert not(root/'plan-before-training.json').exists()
for name in ['voice_source_contract.py','voice_training_cases.py','safe_projection_loss.py']:
    assert sha(scripts/name)==sha(root/name),'Prepared contract changed'
def imp(name,path):
    spec=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(spec);sys.modules[name]=m;spec.loader.exec_module(m);return m
features_module=imp('conditioned_residual_base',scripts/'conditioned-residual-model.py');projection=imp('projection_v1',scripts/'projective-residual-model.py');synth=imp('synth_v1',scripts/'click_peak_loss.py')
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);checks=projection.checks();torch.manual_seed(2026102333);rng=np.random.default_rng(2026102333)
torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checkpoint_path=Path('E:/TarnVeil_GTCRN_Training/smartnet/runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt');assert sha(checkpoint_path)=='017f53a9205fdc99912ce94fcd6db10dc942ca40aba88cafce8b26ed173e62c4'
checkpoint=torch.load(checkpoint_path,map_location='cpu',weights_only=True);teacher=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).eval();teacher.load_state_dict(checkpoint['model'])
for p in teacher.parameters():p.requires_grad_(False)
primary=base/'voice-production-ab-20261023/production-assets/smartnet-v54-psa.onnx';assert sha(primary)=='37009b8639e3e1eb65d065b4b93e4053bf59485e8baed4e5afe50b4b8cdff5ce'
def grids(x):
    long=torch.view_as_real(torch.stft(F.pad(x,(544,0)),1024,480,960,torch.hann_window(960,device=x.device),center=False,return_complex=True).transpose(1,2))
    fine=torch.view_as_real(torch.stft(F.pad(x,(304,0)),512,240,480,torch.hann_window(480,device=x.device),center=False,return_complex=True).transpose(1,2))
    return long,fine.reshape(len(x),-1,2,257,2),fine
test=torch.randn(1,480*8)*.01;long,fine,_=grids(test);h,q=teacher.initial_state(1)
with torch.no_grad():expected=teacher(long,h,q,fine_spectrum=fine)[0].numpy()
opts=ort.SessionOptions();opts.intra_op_num_threads=1;opts.inter_op_num_threads=1;session=ort.InferenceSession(str(primary),opts,providers=['CPUExecutionProvider']);h=h.numpy();q=q.numpy();parts=[]
for at in range(8):
    y,h,q=session.run(['enhanced','hidden_out','log_magnitude_out'],dict(spectrum=long[:,at:at+1].numpy(),fine_spectrum=fine[:,at:at+1].numpy(),hidden=h,previous_log_magnitude=q));parts.append(y)
parity=float(abs(expected-np.concatenate(parts,1)).max());assert parity<1e-4;del session
preparation=load(root/'preparation.json');sources=load(root/'input-sources.json');training=load(root/'train/cases.json');validation=load(root/'validation/cases.json')
for filename,key in [('input-sources.json','sourceManifestSha256'),('train/cases.json','trainCasesSha256'),('validation/cases.json','validationCasesSha256')]:assert sha(root/filename)==preparation[key]
plan=dict(seed=2026102333,steps=3000,snapshots=[3000],architecture='Same275985-parameter real frequency projection head; no architecture enlargement',architectureChecks=checks,
    primaryCheckpointSha256=sha(checkpoint_path),runtimeMainModelSha256=sha(primary),primaryNativeParityMaximum=parity,
    sourceManifestSha256=sha(root/'input-sources.json'),trainCasesSha256=sha(root/'train/cases.json'),validationCasesSha256=sha(root/'validation/cases.json'),
    trainerSha256=sha(Path(__file__)),lossSha256=sha(scripts/'safe_projection_loss.py'),modelSourceSha256=sha(scripts/'projective-residual-model.py'),baseModelSourceSha256=sha(scripts/'conditioned-residual-model.py'),
    initialization='Fresh identical identity-safe architecture, no continued training on previously exposed family-overlap checkpoints',
    inference=dict(removalDeadZone=.1,correctionStrength=.5,placement='before original quiet protection, main model and its state unchanged'),
    target='Direct known clean raw speech for mixtures, zero for noise-only, unchanged primary output for clean controls; bounded real projection oracle uses the same half-strength/dead-zone contract. This is not a raw-noise mask applied after another stage.',
    objective='Balanced positive mask BCE + uniform negative mask BCE (nonzero weight on exact silence), normalized feasible-output fit +2*local source-error regression. Same applied gain during training/inference.',
    sequence='Full11s unroll including10s scene and1s flush. Prefixes0.1/1/3/6s, no hidden reset within a scene. Four stratified cases per optimizer step using two fixed microbatches of2, no state truncation.',
    learningGates=dict(medianOracleCorrectionFitGainMinDb=3,zeroInputAppliedBinsMax=0,cleanFirst100msSpectralAttenuationMaxDb=1),
    qualityGatesUnchanged=dict(cleanWholeRegressionMaxDb=.2,clean100msRegressionMaxDb=1,quietMixtureRegressionMaxDb=.2,overlapPeakMedianGainMinDb=1,overlapP10RegressionMaxDb=.2,pausePeakRegressionMaxDb=.2,wholeEventPairedRmsGainMinDb=3),
    scope='Controlled learnability, not general speech-quality acceptance.32 fixed train cases (16 overlaps,8 clean,4 noise,4 zero),16 final-only internal validation cases. Available source pools are larger than actually used clips. No original16/68 development or reserved voices used for training. No natural whisper/trackpad certification, personal voice, capture, app changes or publication.')
(root/'plan-before-training.json').write_text(json.dumps(plan,indent=2),encoding='utf-8')
for name in [Path(__file__).name,'conditioned-residual-model.py','projective-residual-model.py','click_peak_loss.py']:
    shutil.copyfile(scripts/name,root/name)
teacher=teacher.cuda()
def cache_scene(scene):
    input_path=Path(scene['input']);target_path=Path(scene['target']);assert sha(input_path)==scene['inputSha256']and sha(target_path)==scene['targetSha256']
    x,sr=sf.read(input_path,dtype='float32');s,ssr=sf.read(target_path,dtype='float32');assert sr==ssr==48000
    with torch.no_grad():
        x=torch.tensor(np.pad(x,(0,48000))[None],device='cuda');s=torch.tensor(np.pad(s,(0,48000))[None],device='cuda')
        long,fine,raw=grids(x);h,q=teacher.initial_state(1,'cuda');neural=teacher(long,h,q,fine_spectrum=fine)[0];goal=grids(s)[2]
        identity=scene['kind']in ['control','silence']
        if identity:goal=neural.clone()
        features=features_module.features(raw,neural)
    return dict(scene=scene,features=features[0].cpu(),raw=raw[0].cpu(),neural=neural[0].cpu(),goal=goal[0].cpu(),identity=identity)
cached=[cache_scene(scene)for scene in training['cases']]
print(json.dumps(dict(stage='Prepared frozen training features in RAM only',cases=len(cached),primaryParityMaximum=parity)),flush=True)
model=projection.ProjectiveResidual().cuda().train();optimizer=torch.optim.Adam(model.parameters(),lr=3e-4);history=[];started=time.monotonic()
groups={kind:[i for i,c in enumerate(cached)if c['scene']['kind']==kind]for kind in ['mixture','control','noise-only','silence']}
normal=[i for i in groups['mixture']if cached[i]['scene']['requestedSpeechRmsDbfs']==-24];quiet=[i for i in groups['mixture']if cached[i]['scene']['requestedSpeechRmsDbfs']==-42]
def tensors(rows):
    values={key:torch.stack([r[key]for r in rows]).cuda()for key in ['features','raw','neural','goal']}
    values['identity']=torch.tensor([r['identity']for r in rows],device='cuda');return values
for step in range(1,3001):
    choices=[int(rng.choice(normal)),int(rng.choice(quiet)),int(rng.choice(groups['control'])),int(rng.choice(groups['noise-only'if step%2 else'silence']))]
    optimizer.zero_grad(set_to_none=True);stats=dict(loss=0.,mask=0.,fit=0.,regression=0.)
    for offset in [0,2]:
        v=tensors([cached[i]for i in choices[offset:offset+2]]);logits,_=model(v['features'],model.initial_state(2,'cuda'))
        loss,terms,_,_=objectives(logits,v['neural'],v['goal'],v['raw'],v['identity']);(loss.mean()/2).backward()
        stats['loss']+=float(loss.detach().mean())/2
        for key,value in terms.items():stats[key]+=float(value.detach().mean())/2
    norm=torch.nn.utils.clip_grad_norm_(model.parameters(),3);assert torch.isfinite(norm);optimizer.step()
    if step%100==0:
        row=dict(step=step,seconds=time.monotonic()-started,**stats,gradientNorm=float(norm));history.append(row)
        (root/'training-progress.json').write_text(json.dumps(dict(history=history,scope='Training-only, validation not inspected'),indent=2),encoding='utf-8');print(json.dumps(row),flush=True)
model=model.cpu().eval();torch.save(model.state_dict(),root/'projection-3000.pt')
torch.onnx.export(model,(torch.randn(1,8,257,2),model.initial_state()),str(root/'projection-3000.onnx'),input_names=['features','hidden'],output_names=['removal_logits','hidden_out'],opset_version=18,dynamo=False)
result=dict(seconds=time.monotonic()-started,history=history,checkpointSha256=sha(root/'projection-3000.pt'),onnxSha256=sha(root/'projection-3000.onnx'),runtimeMainModelSha256=sha(primary),planSha256=sha(root/'plan-before-training.json'),productPromotion=False)
(root/'training-result.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
model=model.cuda().eval();rows=[];db=lambda v:float(20*np.log10(max(float(v),1e-20)));rms=lambda v:float(np.sqrt(np.mean(np.asarray(v,dtype='float64')**2)))
def evaluate(c,split):
    scene=c['scene'];v=tensors([c])
    with torch.no_grad():
        logits,_=model(v['features'],model.initial_state(1,'cuda'));_,_,candidate,oracle=objectives(logits,v['neural'],v['goal'],v['raw'],v['identity'])
        decode=lambda value:synth.fine_synthesize(value)[0,304:304+480000].cpu().numpy()
        original=decode(v['neural']);processed=decode(candidate);ideal=decode(oracle);target=decode(v['goal'])
        start=round(scene['activeStartSeconds']*48000);end=round(scene['activeEndSeconds']*48000);section=slice(start,end)
        oracle_change=rms((original-ideal)[section]);fit_error=rms((processed-ideal)[section]);onset=slice(start,start+4800)
        row=dict(id=scene['id'],split=split,kind=scene['kind'],oracleCorrectionRmsDbfs=db(oracle_change),oracleFitGainDb=db(oracle_change)-db(fit_error),
            actualSourceErrorGainDb=db(rms((original-target)[section]))-db(rms((processed-target)[section])),
            oracleSourceErrorGainDb=db(rms((original-target)[section]))-db(rms((ideal-target)[section])),
            first100msRmsLevelChangeDb=db(rms(processed[onset]))-db(rms(original[onset])),
            wholeOutputMaximumDifference=float(np.max(abs(processed-original))))
        if scene['kind']=='control':
            fine_start=round(scene['activeStartSeconds']*200);weight=v['neural'][:,fine_start:fine_start+20].square().sum(-1);gain=applied_gain(logits[:,fine_start:fine_start+20])
            row['first100msSpectralGainDb']=float(10*np.log10(float((gain.square()*weight).sum()/weight.sum().clamp_min(1e-30))))
    return row
with torch.no_grad():
    for c in cached:rows.append(evaluate(c,'train'))
    for scene in validation['cases']:rows.append(evaluate(cache_scene(scene),'validation'))
    logits,_=model(torch.zeros(1,8,257,2400,device='cuda'),model.initial_state(1,'cuda'));gain=applied_gain(logits)
    zero=dict(seconds=12,maximumPredictedRemovalFraction=float(logits.sigmoid().max()),appliedBins=int((gain<1).sum()),minimumGain=float(gain.min()))
summary={}
for split in ['train','validation']:
    mixed=[r for r in rows if r['split']==split and r['kind']=='mixture'];clean=[r for r in rows if r['split']==split and r['kind']=='control']
    summary[split]=dict(overlapPairs=len(mixed),medianOracleFitGainDb=float(np.median([r['oracleFitGainDb']for r in mixed])),medianActualSourceErrorGainDb=float(np.median([r['actualSourceErrorGainDb']for r in mixed])),medianOracleSourceErrorGainDb=float(np.median([r['oracleSourceErrorGainDb']for r in mixed])),worstCleanFirst100msSpectralGainDb=min(r['first100msSpectralGainDb']for r in clean))
gates=dict(trainOracleFit=summary['train']['medianOracleFitGainDb']>=3,zeroSafe=zero['appliedBins']==0,trainCleanOnset=summary['train']['worstCleanFirst100msSpectralGainDb']>=-1,validationCleanOnset=summary['validation']['worstCleanFirst100msSpectralGainDb']>=-1)
(root/'learnability-results.json').write_text(json.dumps(dict(summary=summary,zeroInput=zero,gates=gates,allLearningGatesPassed=all(gates.values()),rows=rows,boundary='Frozen-primary GPU replay before quiet guard. These are learnability and internal validation metrics, not saved-production-WASM or audible quality acceptance. Old16/68 development and reserved voices not evaluated here. No threshold search.'),indent=2),encoding='utf-8')
# Fixed native export reference for a separately executed WASM parity check.
model=model.cpu();fixture=root/'feature-fixture';fixture.mkdir();rng2=np.random.default_rng(2026102334)
raw=rng2.normal(0,.02,(1,40,257,2)).astype('float32');raw[:,:4]=0;neural=raw*rng2.uniform(.01,1,raw.shape).astype('float32')
with torch.no_grad():features=features_module.features(torch.from_numpy(raw),torch.from_numpy(neural));expected=model(features,model.initial_state())[0].numpy()
session=ort.InferenceSession(str(root/'projection-3000.onnx'),opts,providers=['CPUExecutionProvider']);h=np.zeros((1,1,96),dtype='float32');parts=[]
for at in range(0,40,2):
    a,h=session.run(None,dict(features=features[...,at:at+2].numpy().copy(),hidden=h));parts.append(a)
maximum=float(abs(np.concatenate(parts,1)-expected).max());assert maximum<1e-5
features.numpy().tofile(fixture/'expected.f32');np.concatenate(parts,1).tofile(fixture/'native-logits.f32');h.tofile(fixture/'native-hidden.f32')
(root/'export-checks.json').write_text(json.dumps(dict(trainedPytorchNativeStreamingMaxDifference=maximum,modelSha256=sha(root/'projection-3000.onnx')),indent=2),encoding='utf-8')
print(json.dumps(dict(summary=summary,zeroInput=zero,gates=gates),indent=2));print('TRAINING AND LEARNING CHECK COMPLETE',flush=True)
