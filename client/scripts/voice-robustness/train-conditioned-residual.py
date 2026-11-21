"""Post-neural paired residual target, frozen v54; one public-only final checkpoint."""
import ast,hashlib,importlib.util,json,shutil,sys,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
import onnxruntime as ort
neural_basis='--neural-basis' in sys.argv
repo=Path('D:/RuDiscord_test');scripts=repo/'client/scripts/voice-robustness';base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');out=base/('voice-neural-basis-residual-20261023' if neural_basis else 'voice-conditioned-residual-v2-20261023');out.mkdir()
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');from smartnet.model import SmartNetConfig,TarnVeilSmartNet
def imp(name,path):
    spec=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
module=imp('conditioned',scripts/'conditioned-residual-model.py');synth=imp('synthesis',scripts/'click_peak_loss.py')
torch.set_num_threads(2);checked=module.checks();torch.manual_seed(2026102314);rng=np.random.default_rng(2026102314)
torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checkpoint_path=Path('E:/TarnVeil_GTCRN_Training/smartnet/runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt')
assert sha(checkpoint_path)=='017f53a9205fdc99912ce94fcd6db10dc942ca40aba88cafce8b26ed173e62c4'
checkpoint=torch.load(checkpoint_path,map_location='cpu',weights_only=True);teacher=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).eval();teacher.load_state_dict(checkpoint['model'])
for p in teacher.parameters():p.requires_grad_(False)
primary=base/'voice-production-ab-20261023/production-assets/smartnet-v54-psa.onnx';assert sha(primary)=='37009b8639e3e1eb65d065b4b93e4053bf59485e8baed4e5afe50b4b8cdff5ce'
def grids(x):
    long=torch.view_as_real(torch.stft(F.pad(x,(544,0)),1024,480,960,torch.hann_window(960,device=x.device),center=False,return_complex=True).transpose(1,2))
    fine=torch.view_as_real(torch.stft(F.pad(x,(304,0)),512,240,480,torch.hann_window(480,device=x.device),center=False,return_complex=True).transpose(1,2))
    return long,fine.reshape(len(x),-1,2,257,2),fine
# Verify the frozen teacher against the actual production artifact before training.
opts=ort.SessionOptions();opts.intra_op_num_threads=1;opts.inter_op_num_threads=1;session=ort.InferenceSession(str(primary),opts,providers=['CPUExecutionProvider'])
test=torch.randn(1,480*8)*.01;long,fine,_=grids(test);h,q=teacher.initial_state(1)
with torch.no_grad():expected=teacher(long,h,q,fine_spectrum=fine)[0].numpy()
parts=[];h=h.numpy();q=q.numpy()
for at in range(long.shape[1]):
    y,h,q=session.run(['enhanced','hidden_out','log_magnitude_out'],dict(spectrum=long[:,at:at+1].numpy(),fine_spectrum=fine[:,at:at+1].numpy(),hidden=h,previous_log_magnitude=q));parts.append(y)
teacher_difference=float(abs(expected-np.concatenate(parts,1)).max());assert teacher_difference<1e-4
del session
frozen=base/'voice-overlap-decoder-20261022/train-overlap-decoder.py';assert sha(frozen)==load(frozen.parent/'plan-before-training.json')['trainerSha256']
sources=load(base/'voice-overlap-general-20261022/input-sources.json')
plan=dict(seed=2026102314,steps=3000,snapshots=[3000],architectureChecks=checked,teacherCheckpointSha256=sha(checkpoint_path),primaryOnnxSha256=sha(primary),teacherNativeOnnxMaxDifference=teacher_difference,
    duplicatePairedTeacherInputsShareOneResult=True,priorZeroCheckStopDiagnosticSha256=sha(base/'voice-conditioned-residual-20261023/initial-check-diagnostic.json'),
    modelSourceSha256=sha(scripts/'conditioned-residual-model.py'),trainerSha256=sha(Path(__file__)),sourceManifestSha256=sha(base/'voice-overlap-general-20261022/input-sources.json'),
    target='Frozen v54(noisy speech) minus frozen v54(the paired clean speech), at its actual fine spectrum before quiet guard. Raw-noise targets are not reused as post-model residuals.',
    correctionBasis='neural' if neural_basis else 'raw',
    hypothesis='Use the actual neural output as the complex correction carrier; isolate dynamic-range conditioning after the raw-carrier model collapsed toward zero. Same initialization seed, sources,3000 fixed steps, loss and inference settings; no threshold sweep.' if neural_basis else 'Raw carrier at the post-neural target stage.',
    loss='Local normalized complex residual MSE +2*paired-clean correction-to-zero +.5*10ms waveform residual +.25*balanced meaningful-residual classification and clean negatives.',
    inference=dict(confidenceThreshold=.9,correctionStrength=.5,placement='after actual v54 neural output and BEFORE unchanged protect12-bounded-v1; no old external raw click detector'),
    gates=dict(cleanWholeRegressionMaxDb=.2,clean100msRegressionMaxDb=1,quietMixtureRegressionMaxDb=.2,overlapMedianGainMinDb=1,overlapP10RegressionMaxDb=.2,pausePeakRegressionMaxDb=.2,mixed100msRegressionMaxDb=1),
    boundary='One final checkpoint, public444 speech/44 speakers/139 noise. Same16 exposed development, not a fresh holdout; reserved voices untouched. No private training, capture, model promotion or publication. Targets do not include quiet guard; candidate is deliberately inserted before that same guard, and final guard/synthesis must be evaluated.')
(out/'plan-before-training.json').write_text(json.dumps(plan,indent=2));(out/'training-sources.json').write_text(json.dumps(sources,indent=2))
for p in [Path(__file__),scripts/'conditioned-residual-model.py',scripts/'click_peak_loss.py',frozen]:shutil.copyfile(p,out/p.name)
tree=ast.parse(frozen.read_text(encoding='utf-8'));exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in {'read','excerpt','batch'}],type_ignores=[]),str(frozen),'exec'),globals())
speech=[read(r)for r in sources['speech']];noises=[read(r)[:480000]for r in sources['noise']];mouse=[i for i,r in enumerate(sources['noise'])if r['kind']in ['real_mouse','real_trackpad','mouse_click']];length=57600
teacher=teacher.cuda();model=module.ConditionedResidual().cuda().train();optimizer=torch.optim.Adam(model.parameters(),lr=3e-4);history=[];started=time.monotonic()
print(json.dumps(dict(steps=3000,parameters=sum(p.numel()for p in model.parameters()),teacherNativeOnnxMaxDifference=teacher_difference,scope='Predict actual post-neural residual; before quiet guard')),flush=True)
for step in range(1,3001):
    x,s=batch()
    with torch.no_grad():
        both=torch.cat([x,s]);long,fine,raw=grids(both);h,q=teacher.initial_state(8,'cuda');neural=teacher(long,h,q,fine_spectrum=fine)[0]
        # Identical teacher inputs share one computed result, rather than
        # treating batch-position floating point roundoff as a noise target.
        for pair in range(4):
            if torch.equal(both[pair],both[pair+4]):neural[pair+4].copy_(neural[pair])
        target=neural[:4]-neural[4:];assert torch.equal(target[0],torch.zeros_like(target[0]))
        inputs=module.features(raw,neural)
    mask,logits,_=model(inputs,model.initial_state(8,'cuda'));estimate=module.correction(neural if neural_basis else raw,mask)
    frame=lambda t:t.square().sum(-1).mean(-1)
    rp=frame(raw[:4]);yp=frame(neural[:4]);sp=frame(neural[4:]);tp=frame(target)
    residual_loss=(frame(estimate[:4]-target)/(tp+.001*sp+.0001*rp+1e-15)).mean()
    clean_loss=(frame(estimate[4:])/(sp+.001*frame(raw[4:])+1e-15)).mean()
    error=synth.fine_synthesize(estimate[:4]-target)[:,304:];reference=synth.fine_synthesize(target)[:,304:];voice=synth.fine_synthesize(neural[4:])[:,304:]
    n=(error.shape[-1]//480)*480
    pool=lambda v:F.avg_pool1d(v[:,:n,None].transpose(1,2).square(),480,stride=240)[:,0]
    time_loss=torch.log1p(pool(error)/(pool(reference)+.001*pool(voice)+1e-15)).mean()
    label=tp>.01*(yp+sp+1e-15);pos=(F.softplus(-logits[:4])*label).sum()/label.sum().clamp_min(1);neg=(F.softplus(logits[:4])*(~label)).sum()/(~label).sum().clamp_min(1)
    clean_class=F.softplus(logits[4:]).mean();classification=.5*(pos+neg)+clean_class
    loss=residual_loss+2*clean_loss+.5*time_loss+.25*classification;assert torch.isfinite(loss)
    optimizer.zero_grad(set_to_none=True);loss.backward();torch.nn.utils.clip_grad_norm_(model.parameters(),3);optimizer.step()
    if step%250==0:
        ratios=[float((frame(estimate[i]).sum()/(frame(target[i]).sum()+1e-30)).detach())for i in range(1,4)]
        row=dict(step=step,seconds=time.monotonic()-started,loss=float(loss.detach()),residual=float(residual_loss.detach()),clean=float(clean_loss.detach()),time=float(time_loss.detach()),classification=float(classification.detach()),estimateToTargetPowerNoiseNormalQuiet=ratios);history.append(row);print(json.dumps(row),flush=True)
model=model.cpu().eval();torch.save(model.state_dict(),out/'conditioned-3000.pt')
torch.onnx.export(model,(torch.randn(1,8,257,2),model.initial_state()),str(out/'conditioned-3000.onnx'),input_names=['features','hidden'],output_names=['correction_mask','confidence_logits','hidden_out'],opset_version=18,dynamo=False)
(out/'training-result.json').write_text(json.dumps(dict(history=history,seconds=time.monotonic()-started,onnxSha256=sha(out/'conditioned-3000.onnx'),checkpointSha256=sha(out/'conditioned-3000.pt'),runtimeMainModelSha256=sha(primary),frozenEncoderMemoryAndAuxiliaryExact=True,planSha256=sha(out/'plan-before-training.json')),indent=2))
print('TRAINING COMPLETE',flush=True)
