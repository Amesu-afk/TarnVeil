"""One fixed phase-preserving public-only experiment, no development threshold search."""
import ast,hashlib,importlib.util,json,shutil,sys,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
import onnxruntime as ort
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');scripts=Path('D:/RuDiscord_test/client/scripts/voice-robustness');root=base/'voice-projective-residual-20261023';root.mkdir()
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
def imp(name,path):
    spec=importlib.util.spec_from_file_location(name,path);module=importlib.util.module_from_spec(spec);sys.modules[name]=module;spec.loader.exec_module(module);return module
m=imp('conditioned_residual_base',scripts/'conditioned-residual-model.py');projection=imp('projection',scripts/'projective-residual-model.py')
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);checked=projection.checks();torch.manual_seed(2026102324);rng=np.random.default_rng(2026102324)
torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checkpoint_path=Path('E:/TarnVeil_GTCRN_Training/smartnet/runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt')
assert sha(checkpoint_path)=='017f53a9205fdc99912ce94fcd6db10dc942ca40aba88cafce8b26ed173e62c4'
checkpoint=torch.load(checkpoint_path,map_location='cpu',weights_only=True);teacher=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).cuda().eval();teacher.load_state_dict(checkpoint['model'])
for p in teacher.parameters():p.requires_grad_(False)
primary=base/'voice-production-ab-20261023/production-assets/smartnet-v54-psa.onnx';assert sha(primary)=='37009b8639e3e1eb65d065b4b93e4053bf59485e8baed4e5afe50b4b8cdff5ce'
frozen=base/'voice-overlap-decoder-20261022/train-overlap-decoder.py';assert sha(frozen)==load(frozen.parent/'plan-before-training.json')['trainerSha256']
sources=load(base/'voice-overlap-general-20261022/input-sources.json')
plan=dict(seed=2026102324,steps=4000,snapshots=[4000],architectureChecks=checked,teacherCheckpointSha256=sha(checkpoint_path),primaryOnnxSha256=sha(primary),
    modelSourceSha256=sha(scripts/'projective-residual-model.py'),baseModelSourceSha256=sha(scripts/'conditioned-residual-model.py'),trainerSha256=sha(Path(__file__)),sourceManifestSha256=sha(base/'voice-overlap-general-20261022/input-sources.json'),
    hypothesis='Complex residual estimates collapsed. Test a simpler representable nonnegative real projection toward paired clean neural spectrum, without predicting phase or suppressing entire speech frames. Oracle placement check retained99.96percent median correction energy, so keep quiet protection unchanged.',
    target='clamp(1-Re(Y_noisy*conj(Y_clean))/power(Y_noisy),0,1), zero for exact duplicate pairs; before unchanged quiet guard.',
    loss='Power-weighted soft BCE for the optimal bounded real removal fraction; clean and noise weights0.5, overlap2; plus8*nonnegative per-bin paired-clean error regression from half-strength predicted removal. No changes to primary encoder/state/auxiliary.',
    inference=dict(removalDeadZone=.1,correctionStrength=.5,mask='max(0,(sigmoid(logit)-.1)/.9)',eventConfidenceGate=False,placement='before unchanged protect12-bounded-v1'),
    gates=dict(cleanWholeRegressionMaxDb=.2,clean100msRegressionMaxDb=1,quietMixtureRegressionMaxDb=.2,overlapMedianGainMinDb=1,overlapP10RegressionMaxDb=.2,pausePeakRegressionMaxDb=.2,mixed100msRegressionMaxDb=1),
    boundary='Fixed final4000 snapshot, no threshold sweep. Same444 public speech files/44 speakers/139 noises, known16 development; reserved voices untouched. No private training/capture, app change or publication. Frequency attenuation alone does not guarantee preserved speech or monotonically lower PCM peaks.')
(root/'plan-before-training.json').write_text(json.dumps(plan,indent=2));(root/'training-sources.json').write_text(json.dumps(sources,indent=2))
for p in [Path(__file__),scripts/'projective-residual-model.py',scripts/'conditioned-residual-model.py',frozen]:shutil.copyfile(p,root/p.name)
tree=ast.parse(frozen.read_text(encoding='utf-8'));exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in {'read','excerpt','batch','grids'}],type_ignores=[]),str(frozen),'exec'),globals())
speech=[read(r)for r in sources['speech']];noises=[read(r)[:480000]for r in sources['noise']];mouse=[i for i,r in enumerate(sources['noise'])if r['kind']in ['real_mouse','real_trackpad','mouse_click']];length=57600
window=torch.hann_window(960,device='cuda');fine_window=torch.hann_window(480,device='cuda')
model=projection.ProjectiveResidual().cuda().train();optimizer=torch.optim.Adam(model.parameters(),lr=3e-4);history=[];started=time.monotonic()
print(json.dumps(dict(steps=4000,parameters=sum(p.numel()for p in model.parameters()),scope=plan['hypothesis'])),flush=True)
for step in range(1,4001):
    x,s=batch()
    with torch.no_grad():
        both=torch.cat([x,s]);long,fine,raw=grids(both);h,q=teacher.initial_state(8,'cuda');y=teacher(long,h,q,fine_spectrum=fine)[0]
        for pair in range(4):
            if torch.equal(both[pair],both[pair+4]):y[pair+4].copy_(y[pair])
        target=torch.cat([y[4:],y[4:]]);yp=y.square().sum(-1);sp=target.square().sum(-1)
        optimal=(1-(y*target).sum(-1)/(yp+1e-30)).clamp(0,1);optimal=torch.where(yp>1e-20,optimal,torch.zeros_like(optimal))
        assert not optimal[0].count_nonzero() and not optimal[4:].count_nonzero()
        weights=(yp/(yp.mean(-1,keepdim=True)+1e-15)).clamp_max(32)
        inputs=m.features(raw,y)
    logits,_=model(inputs,model.initial_state(8,'cuda'));prob=logits.sigmoid()
    bce=(F.binary_cross_entropy_with_logits(logits,optimal,reduction='none')*weights).sum((1,2))/weights.sum((1,2)).clamp_min(1e-15)
    estimate=y*(1-.5*prob)[...,None]
    regression=(((estimate-target).square().sum(-1)-(y-target).square().sum(-1)).clamp_min(0).mean(-1)/(yp.mean(-1)+sp.mean(-1)+1e-15)).mean()
    loss=.5*(bce[0]+bce[4:].mean())+.5*bce[1]+2*bce[2:4].mean()+8*regression
    assert torch.isfinite(loss);optimizer.zero_grad(set_to_none=True);loss.backward();torch.nn.utils.clip_grad_norm_(model.parameters(),3);optimizer.step()
    if step%250==0:
        row=dict(step=step,seconds=time.monotonic()-started,loss=float(loss.detach()),regression=float(regression.detach()),rowBce=bce.detach().cpu().tolist(),meanRemovalNormalQuiet=prob[2:4].mean((1,2)).detach().cpu().tolist());history.append(row);print(json.dumps(row),flush=True)
model=model.cpu().eval();torch.save(model.state_dict(),root/'projection-4000.pt')
torch.onnx.export(model,(torch.randn(1,8,257,2),model.initial_state()),str(root/'projection-4000.onnx'),input_names=['features','hidden'],output_names=['removal_logits','hidden_out'],opset_version=18,dynamo=False)
# Compare the trained final snapshot on a fixed sequence across full PyTorch/native streaming ONNX.
rng2=np.random.default_rng(2026102325);raw=rng2.normal(0,.02,(1,40,257,2)).astype('float32');raw[:,:4]=0;neural=raw*rng2.uniform(.01,1,raw.shape).astype('float32')
with torch.no_grad():features=m.features(torch.from_numpy(raw),torch.from_numpy(neural));expected=model(features,model.initial_state())
opts=ort.SessionOptions();opts.intra_op_num_threads=1;opts.inter_op_num_threads=1;session=ort.InferenceSession(str(root/'projection-4000.onnx'),opts,providers=['CPUExecutionProvider'])
h=np.zeros((1,1,96),dtype='float32');parts=[]
for at in range(0,40,2):
    a,h=session.run(None,dict(features=features[...,at:at+2].numpy().copy(),hidden=h));parts.append(a)
maximum=float(abs(np.concatenate(parts,1)-expected[0].numpy()).max());assert maximum<1e-5
fixture=root/'feature-fixture';fixture.mkdir();features.numpy().tofile(fixture/'expected.f32');np.concatenate(parts,1).tofile(fixture/'native-logits.f32');h.tofile(fixture/'native-hidden.f32')
screen=root/'screen';screen.mkdir();shutil.copyfile(base/'voice-conditioned-residual-v2-20261023/screen/cases.json',screen/'cases.json')
(root/'training-result.json').write_text(json.dumps(dict(history=history,seconds=time.monotonic()-started,onnxSha256=sha(root/'projection-4000.onnx'),checkpointSha256=sha(root/'projection-4000.pt'),runtimeMainModelSha256=sha(primary),frozenEncoderMemoryAndAuxiliaryExact=True,planSha256=sha(root/'plan-before-training.json'),trainedPytorchNativeStreamingMaxDifference=maximum),indent=2))
print('TRAINING COMPLETE',flush=True)
