"""Raw-signal sample declicker before the unchanged primary denoiser."""
import ast,hashlib,importlib.util,json,shutil,sys,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
repo=Path('D:/RuDiscord_test');scripts=repo/'client/scripts/voice-robustness';base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');out=base/'voice-sample-preclick-20261022';out.mkdir()
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
def imp(name,p):
 spec=importlib.util.spec_from_file_location(name,p);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
module=imp('sample_model',scripts/'sample-click-model.py');losses=imp('local_loss',scripts/'impulse-local-loss.py');torch.set_num_threads(2);torch.manual_seed(2026102271);rng=np.random.default_rng(2026102271);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checked=module.checks('gain');loss_checked=losses.checks();torch.manual_seed(2026102271)
sources=load(base/'voice-overlap-general-20261022/input-sources.json');frozen=base/'voice-overlap-decoder-20261022/train-overlap-decoder.py';assert sha(frozen)==load(frozen.parent/'plan-before-training.json')['trainerSha256']
plan=dict(seed=2026102271,steps=1200,snapshots=[1200],architectureChecks=checked,lossChecks=loss_checked,
          sourceManifestSha256=sha(base/'voice-overlap-general-20261022/input-sources.json'),trainerSha256=sha(Path(__file__)),modelSourceSha256=sha(scripts/'sample-click-model.py'),lossSourceSha256=sha(scripts/'impulse-local-loss.py'),
          inputs='Raw waveform and its causal first difference, normalized as features only',mode='gain',location='before primary model',
          learningRate=3e-4,lossWeights=dict(cleanPaired1ms=64,noiseOnlyToZero=8,localizedRawImpulse=32,outsideImpulse=32),
          gates=dict(cleanWholeRegressionMaxDb=.2,clean100msRegressionMaxDb=1,quietMixtureRegressionMaxDb=.2,overlapMedianGainMinDb=1,overlapP10RegressionMaxDb=.2,pausePeakRegressionMaxDb=.2),
          scope='One fixed raw-domain pre-clicker, public444 speech/139 noise, no base-network teacher or private recordings in training. Learns before primary nonlinear reconstruction. Targets/source impulse labels used only in training. Cascade must be evaluated through same old primary WASM/DSP/guard. No current realtime or promotion claim.')
(out/'plan-before-training.json').write_text(json.dumps(plan,indent=2));(out/'training-sources.json').write_text(json.dumps(sources,indent=2))
for p in [Path(__file__),scripts/'sample-click-model.py',scripts/'impulse-local-loss.py',frozen]:shutil.copyfile(p,out/p.name)
tree=ast.parse(frozen.read_text(encoding='utf-8'));exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in {'read','excerpt','batch'}],type_ignores=[]),str(frozen),'exec'),globals())
speech=[read(r)for r in sources['speech']];noises=[read(r)[:480000]for r in sources['noise']];mouse=[i for i,r in enumerate(sources['noise'])if r['kind']in ['real_mouse','real_trackpad','mouse_click']];length=57600
def features(x):
 derivative=torch.nn.functional.pad(x[:,1:]-x[:,:-1],(1,0));return module.normalize(x,derivative)
model=module.SampleClickModel().cuda().train();optimizer=torch.optim.Adam(model.parameters(),lr=3e-4);history=[];started=time.monotonic();print(json.dumps(dict(steps=1200,trainable=sum(p.numel()for p in model.parameters()),scope='preprocessing raw audio before primary model')),flush=True)
for step in range(1,1201):
 x,s=batch();gain=model(features(x));clean_gain=model(features(s));y=x*gain;clean_output=s*clean_gain;noise=x-s;mask=losses.support(noise)
 clean=losses.local_voice_error(clean_output-s,s);impulse=losses.impulse_error(y[2:]-s[2:],noise[2:],mask[2:]);outside=losses.local_voice_error((y[2:]-x[2:])*(1-mask[2:]),x[2:]);noise_zero=torch.log1p(y[1].square().mean()/x[1].square().mean().clamp_min(1e-16))
 if step==1:assert float(clean.detach())==float(outside.detach())==0
 loss=64*clean+8*noise_zero+32*impulse+32*outside
 assert torch.isfinite(loss);optimizer.zero_grad(set_to_none=True);loss.backward();torch.nn.utils.clip_grad_norm_(model.parameters(),1);optimizer.step()
 if step%100==0:
  row=dict(step=step,seconds=time.monotonic()-started,loss=float(loss.detach()),clean=float(clean.detach()),impulse=float(impulse.detach()));history.append(row);print(json.dumps(row),flush=True)
model=model.cpu().eval();torch.save(model.state_dict(),out/'preclick-1200.pt');wrapper=module.StepExport(model)
torch.onnx.export(wrapper,(torch.randn(1,2,480),*model.initial_states()),str(out/'preclick-1200.onnx'),input_names=['features']+['state_'+str(i)for i in range(9)],output_names=['gain']+['next_state_'+str(i)for i in range(9)],opset_version=18,dynamo=False)
(out/'training-result.json').write_text(json.dumps(dict(history=history,seconds=time.monotonic()-started,onnxSha256=sha(out/'preclick-1200.onnx'),checkpointSha256=sha(out/'preclick-1200.pt'),planSha256=sha(out/'plan-before-training.json'),runtimeMainModelSha256='622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13'),indent=2));print('TRAINING COMPLETE',flush=True)
