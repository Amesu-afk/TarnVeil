"""Separate discrimination from waveform-regression identity collapse."""
import ast,hashlib,importlib.util,json,shutil,sys,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
repo=Path('D:/RuDiscord_test');scripts=repo/'client/scripts/voice-robustness';base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');out=base/'voice-click-detector-20261023';out.mkdir()
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
spec=importlib.util.spec_from_file_location('sample_model',scripts/'sample-click-model.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
torch.set_num_threads(2);torch.manual_seed(2026102301);rng=np.random.default_rng(2026102301);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checked=module.checks('logits');torch.manual_seed(2026102301)
sources=load(base/'voice-overlap-general-20261022/input-sources.json');frozen=base/'voice-overlap-decoder-20261022/train-overlap-decoder.py';assert sha(frozen)==load(frozen.parent/'plan-before-training.json')['trainerSha256']
plan=dict(seed=2026102301,steps=4000,snapshots=[4000],architectureChecks=checked,
          sourceManifestSha256=sha(base/'voice-overlap-general-20261022/input-sources.json'),trainerSha256=sha(Path(__file__)),modelSourceSha256=sha(scripts/'sample-click-model.py'),batchHelperSha256=sha(frozen),
          labels=dict(relativeNoisePeak=.15,postSupportSamples=384,noFuturePreSupport=True),
          loss='Mean positive BCE + mean negative BCE + mean paired-clean negative BCE; class terms balanced independent of sparse event prevalence.',
          thresholdsToReport=[.5,.9,.99,.999],fixedHighThreshold=.99,
          developmentGates=dict(cleanFalsePositiveSampleFractionMax=.001,cleanFalseAlarmClustersMax=0,speechClickEventRecallMin=.8),
          scope='Detector only, does not alter audio. One fixed final4000 snapshot on public444 speech/139 noise; clean/noisy crops paired. Runtime receives only raw and causal first difference normalized as features. Ground-truth noise/source positions only label training/scorer. Known16 exposed development, no private capture, new holdout, deployment or denoise quality claim.')
(out/'plan-before-training.json').write_text(json.dumps(plan,indent=2));(out/'training-sources.json').write_text(json.dumps(sources,indent=2))
for p in [Path(__file__),scripts/'sample-click-model.py',frozen]:shutil.copyfile(p,out/p.name)
tree=ast.parse(frozen.read_text(encoding='utf-8'));exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in {'read','excerpt','batch'}],type_ignores=[]),str(frozen),'exec'),globals())
speech=[read(r)for r in sources['speech']];noises=[read(r)[:480000]for r in sources['noise']];mouse=[i for i,r in enumerate(sources['noise'])if r['kind']in ['real_mouse','real_trackpad','mouse_click']];length=57600
def features(x):return module.normalize(x,F.pad(x[:,1:]-x[:,:-1],(1,0)))
def labels(noise):
 peak=noise.abs().amax(-1,keepdim=True).clamp_min(1e-8);active=(noise.abs()>.15*peak).to(noise.dtype);return F.max_pool1d(F.pad(active[:,None],(384,0)),385,stride=1)[:,0]
model=module.SampleClickModel('logits').cuda().train();optimizer=torch.optim.Adam(model.parameters(),lr=3e-4);history=[];started=time.monotonic();print(json.dumps(dict(steps=4000,trainable=sum(p.numel()for p in model.parameters()),scope='Audio unchanged; independent impulse detector')),flush=True)
for step in range(1,4001):
 x,s=batch();logits=model(features(x));clean_logits=model(features(s));target=labels(x-s);positive=target>0;negative=~positive
 loss_pos=(F.softplus(-logits)*positive).sum()/positive.sum().clamp_min(1);loss_neg=(F.softplus(logits)*negative).sum()/negative.sum().clamp_min(1);loss_clean=F.softplus(clean_logits).mean();loss=loss_pos+loss_neg+loss_clean
 assert torch.isfinite(loss);optimizer.zero_grad(set_to_none=True);loss.backward();torch.nn.utils.clip_grad_norm_(model.parameters(),3);optimizer.step()
 if step%500==0:
  row=dict(step=step,seconds=time.monotonic()-started,loss=float(loss.detach()),positive=float(loss_pos.detach()),negative=float(loss_neg.detach()),clean=float(loss_clean.detach()));history.append(row);print(json.dumps(row),flush=True)
model=model.cpu().eval();torch.save(model.state_dict(),out/'detector-4000.pt');wrapper=module.StepExport(model)
torch.onnx.export(wrapper,(torch.randn(1,2,480),*model.initial_states()),str(out/'detector-4000.onnx'),input_names=['features']+['state_'+str(i)for i in range(9)],output_names=['click_logits']+['next_state_'+str(i)for i in range(9)],opset_version=18,dynamo=False)
(out/'training-result.json').write_text(json.dumps(dict(history=history,seconds=time.monotonic()-started,onnxSha256=sha(out/'detector-4000.onnx'),checkpointSha256=sha(out/'detector-4000.pt'),planSha256=sha(out/'plan-before-training.json')),indent=2));print('TRAINING COMPLETE',flush=True)
