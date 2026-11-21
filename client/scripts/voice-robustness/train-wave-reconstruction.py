"""One fixed waveform learning test, using exact production-WASM paired labels."""
import hashlib,json,shutil,time,sys
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
import onnxruntime as ort
from wave_reconstruction_model import WaveReconstruction,waveform_features,feature_window,HOP,FUTURE,WINDOW,TARGET_START,MAX_LOOKAHEAD
from wave_reconstruction_current_model import CurrentBasisReconstruction
from wave_task_balance import balanced_task_gradients
curriculum='--curriculum'in sys.argv
balanced_tasks=curriculum or'--balanced-tasks'in sys.argv
current_basis=balanced_tasks or'--current-basis'in sys.argv
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');target_root=base/'voice-wave-reconstruction-v1-20261023';root=base/('voice-wave-reconstruction-v4-20261023'if curriculum else'voice-wave-reconstruction-v3-20261023'if balanced_tasks else'voice-wave-reconstruction-v2-20261023'if current_basis else'voice-wave-reconstruction-v1-20261023');scripts=Path(__file__).parent
root.mkdir(exist_ok=True)
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
assert not(root/'plan-before-training.json').exists()
if current_basis:
    for name in ['training-cases.json','target-plan-before-render.json','input-sources.json','primary-cache-parity.json']:
        shutil.copyfile(target_root/name,root/name)
data=load(root/'training-cases.json');assert load(root/'primary-cache-parity.json')['passed']
torch.set_num_threads(2);torch.manual_seed(2026102336);rng=np.random.default_rng(2026102336)
torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
model=(CurrentBasisReconstruction()if current_basis else WaveReconstruction()).cuda().train()
plan=dict(seed=2026102336,steps=4000,snapshots=[4000],trainingCasesSha256=sha(root/'training-cases.json'),targetPlanSha256=sha(root/'target-plan-before-render.json'),
    actualPrimaryRunSha256=data['actualPrimaryRunSha256'],parameters=sum(p.numel()for p in model.parameters()),
    modelSourceSha256=sha(scripts/('wave_reconstruction_current_model.py'if current_basis else'wave_reconstruction_model.py')),baseModelSourceSha256=sha(scripts/'wave_reconstruction_model.py'),featureJavascriptSha256=sha(scripts/'wave-reconstruction-features.mjs'),trainerSha256=sha(Path(__file__)),
    input='Aligned original raw signal, original full primary/quiet-guard processed signal, and level feature. Causal20ms RMS of both signals; normalization is only for estimation.',
    output='Signed waveform paired correction after original primary/quiet guard/synthesis; fixed half-strength. No source noise, clean speech, source ID or event labels at inference.',
    model=('Target-aligned current raw/processed basis, context predicts signed coefficients bounded to+-2. Zero output when the current basis is zero even with nonzero coefficient bias; same finite context and timing.'if current_basis else'Bias-free finite-context TCN with lossless8-sample packing,64 channels,8 dilated blocks; zero final projection at initialization.'),
    architectureDiagnosticSha256=sha(base/'voice-wave-reconstruction-v2-20261023/current-path-diagnostic.json')if current_basis else None,
    optimizerUpdate='Separate L2-normalized correction and preservation gradients, equal average, epsilon1e-8; same Huber losses and Adam/clip'if balanced_tasks else'Ordinary mean loss gradient and global clip',
    taskGradientDiagnosticSha256=sha(base/'voice-wave-reconstruction-v2-20261023/task-gradient-diagnostic.json')if balanced_tasks else None,
    taskBalanceSourceSha256=sha(scripts/'wave_task_balance.py')if balanced_tasks else None,
    curriculum=([dict(steps=[1,2000],update='Correction windows only; same Huber and global clip'),dict(steps=[2001,4000],update='Joint normalized correction/preservation gradients')]if curriculum else None),
    phase1SnapshotPurpose='Diagnostic training-only evaluation, never selected for quality or publication; final4000 mandatory'if curriculum else None,
    singleWindowDiagnosticSha256=sha(base/'voice-wave-reconstruction-v3-20261023/single-window-diagnostic.json')if curriculum else None,
    timing=dict(packedSamples=8,inputWindowSamples=WINDOW,outputSamples=HOP,targetStartInWindow=TARGET_START,futureHopSamples=FUTURE,conservativeMaximumFutureSamples=MAX_LOOKAHEAD),
    sampling='16 windows per step:4 normal and4 quiet positive-correction windows;4 clean speech;2 noise-only;1 exact-zero;1 low-correction mixed window. Positions randomly jittered at sample resolution. Train scenes only.',
    loss='One normalized waveform Huber objective: normalized target/prediction divided by mean absolute target correction +.002*mean absolute base +1e-4. No event classifier or frame-wide audio gate.',
    correctionStrength=.5,learningRate=3e-4,gradientClip=3,
    learningGates=dict(trainMedianEventCorrectionFitGainMinDb=3,zeroCorrectionExact=True,cleanFirst100msRmsAttenuationMaxDb=1),
    exportGates=dict(featureMaximumDifference=2e-5,nativeWasmCorrectionMaximumDifference=1e-6),
    boundary='Small fixed public learning study only, not product acceptance.16 internal-development scenes already exposed by preceding experiments. Same source split, no natural whisper/independent trackpad coverage. Extra future and compute cost not enabled in product. No private capture, enrollment, primary state change, threshold sweep or publication.')
(root/'plan-before-training.json').write_text(json.dumps(plan,indent=2),encoding='utf-8')
for name in [Path(__file__).name,'wave_reconstruction_model.py','wave_reconstruction_current_model.py','wave-reconstruction-features.mjs','test_wave_reconstruction.py','test_wave_current_basis.py','wave_task_balance.py','test_wave_task_balance.py']:
    destination=root/name
    if destination.exists()and sha(destination)!=sha(scripts/name):shutil.copyfile(destination,root/(name+'.before-stream-feature-contract'))
    shutil.copyfile(scripts/name,destination)
def read(path,expected=None):
    if expected:assert sha(Path(path))==expected
    x,sr=sf.read(path,dtype='float32');assert sr==48000 and len(x)==480000 and np.isfinite(x).all();return x
def cache(scene):
    raw=read(scene['input'],scene['inputSha256']);basewave=read(scene['baselineFile'],scene['baselineSha256']);delta=read(scene['correctionTarget'],scene['correctionTargetSha256'])
    features,scale=waveform_features(raw,basewave);blocks=delta.reshape(-1,HOP);energy=np.mean(blocks.astype('float64')**2,axis=1)
    positive=np.flatnonzero(energy>float(energy.max())*.0025)if energy.max()>0 else np.zeros(0,dtype='int64')
    negative=np.flatnonzero(energy<=max(float(energy.max())*.0001,1e-24))
    return dict(scene=scene,features=features,scale=scale,base=basewave,delta=delta,positive=positive,negative=negative)
train_cache=[cache(s)for s in data['cases']if s['split']=='train'];print(json.dumps(dict(stage='Training caches ready',cases=len(train_cache),parameters=plan['parameters'])),flush=True)
groups={kind:[r for r in train_cache if r['scene']['kind']==kind]for kind in ['mixture','control','noise-only','silence']}
normal=[r for r in groups['mixture']if r['scene']['requestedSpeechRmsDbfs']==-24];quiet=[r for r in groups['mixture']if r['scene']['requestedSpeechRmsDbfs']==-42]
def pick(rows):return rows[int(rng.integers(len(rows)))]
def position(record,mode):
    scene=record['scene']
    if mode in ['positive','negative']and len(record[mode]):
        at=int(rng.choice(record[mode]))*HOP+int(rng.integers(-240,241))
    elif scene['kind']=='control':
        at=round(scene['activeStartSeconds']*48000)if rng.random()<.5 else int(rng.integers(round(scene['activeStartSeconds']*48000),round(scene['activeEndSeconds']*48000)-HOP+1))
    else:at=int(rng.integers(0,480000-HOP+1))
    return max(0,min(480000-HOP,at))
optimizer=torch.optim.Adam(model.parameters(),lr=3e-4);history=[];started=time.monotonic()
for step in range(1,4001):
    selected=[(pick(normal),'positive','normal')for _ in range(4)]+[(pick(quiet),'positive','quiet')for _ in range(4)]+[(pick(groups['control']),'active','clean')for _ in range(4)]+[(pick(groups['noise-only']),'positive','noise')for _ in range(2)]+[(pick(groups['silence']),'random','zero'),(pick(groups['mixture']),'negative','mixedNegative')]
    windows=[];targets=[];base_norm=[]
    for record,mode,_ in selected:
        at=position(record,mode);sl=slice(at,at+HOP);windows.append(feature_window(record['features'],at));targets.append(record['delta'][sl]/record['scale'][sl]);base_norm.append(record['base'][sl]/record['scale'][sl])
    x=torch.tensor(np.stack(windows),device='cuda');target=torch.tensor(np.stack(targets),device='cuda');b=torch.tensor(np.stack(base_norm),device='cuda')
    predicted=model.normalized_correction(x);den=target.abs().mean(-1,keepdim=True)+.002*b.abs().mean(-1,keepdim=True)+1e-4
    per=F.smooth_l1_loss(predicted/den,target/den,reduction='none',beta=.5).mean(-1);loss=per.mean();assert torch.isfinite(loss)
    optimizer.zero_grad(set_to_none=True);task_norms=[]
    positive=[i for i,r in enumerate(selected)if r[2]in ['normal','quiet','noise']];negative=[i for i,r in enumerate(selected)if r[2]in ['clean','mixedNegative']]
    if curriculum and step<=2000:per[positive].mean().backward()
    elif balanced_tasks:
        task_norms=balanced_task_gradients([per[positive].mean(),per[negative].mean()],model.parameters())
    else:loss.backward()
    norm=torch.nn.utils.clip_grad_norm_(model.parameters(),3);assert torch.isfinite(norm);optimizer.step()
    if curriculum and step==2000:torch.save({k:v.detach().cpu()for k,v in model.state_dict().items()},root/'wave-phase1-2000.pt')
    if step%200==0:
        values=per.detach().cpu().numpy();row=dict(step=step,phase='correction-warmup'if curriculum and step<=2000 else'joint',seconds=time.monotonic()-started,loss=float(loss.detach()),gradientNorm=float(norm),taskGradientNorms=[float(v)for v in task_norms],tasks={name:float(np.mean([values[i]for i,r in enumerate(selected)if r[2]==name]))for name in ['normal','quiet','clean','noise','zero','mixedNegative']});history.append(row)
        (root/'training-progress.json').write_text(json.dumps(dict(history=history,scope='Training only, no development checkpoint selection'),indent=2),encoding='utf-8');print(json.dumps(row),flush=True)
model=model.cpu().eval();torch.save(model.state_dict(),root/'wave-4000.pt')
torch.onnx.export(model,(torch.randn(1,3,WINDOW),torch.ones(1,HOP)*.01),str(root/'wave-4000.onnx'),input_names=['features','scale'],output_names=['correction'],opset_version=18,dynamo=False)
result=dict(history=history,seconds=time.monotonic()-started,checkpointSha256=sha(root/'wave-4000.pt'),onnxSha256=sha(root/'wave-4000.onnx'),planSha256=sha(root/'plan-before-training.json'),modelPromoted=False)
(root/'training-result.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
model=model.cuda().eval();rows=[];db=lambda v:float(20*np.log10(max(float(v),1e-20)));rms=lambda v:float(np.sqrt(np.mean(np.asarray(v,dtype='float64')**2)))
def evaluate(record,split):
    scene=record['scene'];features=np.pad(record['features'],((0,0),(0,FUTURE)))
    with torch.no_grad():prediction=model.core(torch.tensor(features[None],device='cuda'))[0,FUTURE:FUTURE+480000].cpu().numpy()*record['scale']
    a=record['base'].astype('float64');pred=prediction.astype('float64');d=record['delta'].astype('float64');b=a-.5*pred;o=a-.5*d;truth=read(scene['target']).astype('float64');clean=read(scene['cleanPrimaryFile'],scene['cleanPrimarySha256']).astype('float64')
    start=round(scene['activeStartSeconds']*48000);end=round(scene['activeEndSeconds']*48000);sl=slice(start,end);onset=slice(start,start+4800)
    row=dict(id=scene['id'],split=split,kind=scene['kind'],activeCorrectionFitGainDb=db(rms(d[sl]))-db(rms((pred-d)[sl])),first100msRmsLevelChangeDb=db(rms(b[onset]))-db(rms(a[onset])),wholeOutputMaximumDifference=float(abs(b-a).max()),outputPeak=float(abs(b).max()))
    if scene['kind']=='mixture':
        at=scene['eventSample'];event=slice(at-480,at+5760)
        row.update(eventCorrectionFitGainDb=db(rms(d[event]))-db(rms((pred-d)[event])),eventFullErrorRmsGainDb=db(rms((a-truth)[event]))-db(rms((b-truth)[event])),eventFullErrorPeakGainDb=db(np.max(abs((a-truth)[event])))-db(np.max(abs((b-truth)[event]))),eventPairedEffectRmsGainDb=db(rms((a-clean)[event]))-db(rms((b-clean)[event])),targetCorrectionRmsDbfs=db(rms(d[event])))
    if scene['kind']=='control':
        windows=[db(rms(b[t:t+4800]))-db(rms(a[t:t+4800]))for t in range(start,end-4800+1,4800)if rms(a[t:t+4800])>1e-7]
        row['worstActive100msRmsLevelChangeDb']=min(windows)if windows else 0.
    return row
with torch.no_grad():
    for record in train_cache:rows.append(evaluate(record,'train'))
    for scene in data['cases']:
        if scene['split']!='train':rows.append(evaluate(cache(scene),'development'))
    zero=model(torch.zeros(1,3,WINDOW,device='cuda'),torch.ones(1,HOP,device='cuda')*1e-6);zero_max=float(zero.abs().max())
summary={}
for split in ['train','development']:
    mix=[r for r in rows if r['split']==split and r['kind']=='mixture'];clean=[r for r in rows if r['split']==split and r['kind']=='control']
    summary[split]=dict(medianEventCorrectionFitGainDb=float(np.median([r['eventCorrectionFitGainDb']for r in mix])),medianEventFullErrorRmsGainDb=float(np.median([r['eventFullErrorRmsGainDb']for r in mix])),medianEventPairedEffectRmsGainDb=float(np.median([r['eventPairedEffectRmsGainDb']for r in mix])),worstCleanFirst100msRmsLevelChangeDb=min(r['first100msRmsLevelChangeDb']for r in clean),worstCleanActive100msRmsLevelChangeDb=min(r['worstActive100msRmsLevelChangeDb']for r in clean))
gates=dict(trainCorrectionFit=summary['train']['medianEventCorrectionFitGainDb']>=3,zeroExact=zero_max==0,trainCleanOnset=summary['train']['worstCleanFirst100msRmsLevelChangeDb']>=-1,developmentCleanOnset=summary['development']['worstCleanFirst100msRmsLevelChangeDb']>=-1)
(root/'learning-results.json').write_text(json.dumps(dict(summary=summary,zeroMaximumCorrection=zero_max,gates=gates,allLearningGatesPassed=all(gates.values()),rows=rows,boundary='Exact cached original-WASM baseline/labels; trained head full finite-context GPU evaluation. Paired effect includes speech processing changes. Known development, no reserved voices, browser timing or acoustic certification.'),indent=2),encoding='utf-8')
if curriculum:
    model.load_state_dict(torch.load(root/'wave-phase1-2000.pt',map_location='cuda',weights_only=True));phase_rows=[evaluate(c,'train-phase1')for c in train_cache]
    phase_mixed=[r for r in phase_rows if r['kind']=='mixture']
    phase_summary={key:float(np.median([r[key]for r in phase_mixed]))for key in ['eventCorrectionFitGainDb','eventFullErrorRmsGainDb','eventPairedEffectRmsGainDb']}
    (root/'phase1-diagnostic.json').write_text(json.dumps(dict(summary=phase_summary,rows=phase_rows,snapshotSha256=sha(root/'wave-phase1-2000.pt'),scope='Predeclared train-only warmup diagnostic, not selected candidate or product quality. No development inspection of this snapshot.'),indent=2),encoding='utf-8')
    model.load_state_dict(torch.load(root/'wave-4000.pt',map_location='cuda',weights_only=True))
# A real multi-window feature/export fixture, including quiet input and exact zero.
fixture=root/'runtime-fixture';fixture.mkdir();rng2=np.random.default_rng(2026102337);raw=rng2.normal(0,.02,10000).astype('float32');raw[:960]=0;raw[6000:8500]*=1e-3;processed=(raw*.7).astype('float32');features,scale=waveform_features(raw,processed)
raw.tofile(fixture/'raw.f32');processed.tofile(fixture/'processed.f32');features.tofile(fixture/'features.f32');scale.tofile(fixture/'scale.f32');model=model.cpu()
opts=ort.SessionOptions();opts.intra_op_num_threads=1;opts.inter_op_num_threads=1;session=ort.InferenceSession(str(root/'wave-4000.onnx'),opts,providers=['CPUExecutionProvider']);maximum=0;fixture_rows=[]
for at in [0,4800,7680]:
    f=feature_window(features,at)[None];s=scale[None,at:at+HOP]
    with torch.no_grad():expected=model(torch.from_numpy(f),torch.from_numpy(s)).numpy()
    actual=session.run(None,dict(features=f,scale=s))[0];maximum=max(maximum,float(abs(actual-expected).max()));actual.tofile(fixture/(str(at)+'-native.f32'));fixture_rows.append(dict(sourceStart=at))
assert maximum<=1e-6
(root/'export-checks.json').write_text(json.dumps(dict(pytorchNativeMaximumDifference=maximum,fixture=fixture_rows,modelSha256=result['onnxSha256']),indent=2),encoding='utf-8')
print(json.dumps(dict(summary=summary,gates=gates,zeroMaximumCorrection=zero_max),indent=2));print('WAVEFORM LEARNING COMPLETE',flush=True)
