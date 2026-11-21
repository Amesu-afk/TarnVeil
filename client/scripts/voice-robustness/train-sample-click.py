"""Public-only paired waveform learning after the frozen accepted model."""
import ast,hashlib,importlib.util,json,shutil,sys,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
repo=Path('D:/RuDiscord_test');scripts=repo/'client/scripts/voice-robustness';base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');out=base/'voice-sample-click-20261022';out.mkdir()
sha=lambda p:hashlib.sha256(Path(p).read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');sys.path.insert(0,str(scripts));from smartnet.model import SmartNetConfig,TarnVeilSmartNet
from click_peak_loss import fine_synthesize
def imp(name,path):
 spec=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
module=imp('sample_model',scripts/'sample-click-model.py');losses=imp('local_losses',scripts/'impulse-local-loss.py')
torch.set_num_threads(2);torch.manual_seed(2026102267);rng=np.random.default_rng(2026102267);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checked=module.checks();loss_checks=losses.checks();torch.manual_seed(2026102267)
sources=load(base/'voice-overlap-general-20261022/input-sources.json');frozen=base/'voice-overlap-decoder-20261022/train-overlap-decoder.py';assert sha(frozen)==load(frozen.parent/'plan-before-training.json')['trainerSha256']
plan=dict(seed=2026102267,steps=800,snapshots=[800],architecture=checked,lossChecks=loss_checks,
          normalizerWindowSamples=4800,featureOnlyNormalization=True,additionalNetwork=True,
          trainerSha256=sha(Path(__file__)),modelSourceSha256=sha(scripts/'sample-click-model.py'),lossSourceSha256=sha(scripts/'impulse-local-loss.py'),sourceManifestSha256=sha(base/'voice-overlap-general-20261022/input-sources.json'),batchHelperSha256=sha(frozen),
          learningRate=3e-4,lossWeights=dict(pairedClean=64,noiseOnlyIdentity=32,localizedImpulse=32,outsideImpulse=32),
          gates=dict(cleanWholeRegressionMaxDb=.2,clean100msRegressionMaxDb=1,quietMixtureRegressionMaxDb=.2,overlapMedianGainMinDb=1,overlapP10RegressionMaxDb=.2,pausePeakRegressionMaxDb=.2),
          scope='One final800 sample-domain model, public444 speech and139 noise only. Input: aligned raw and accepted denoiser output. No target/event coordinates at inference. New network and rolling history add runtime cost requiring measurement if quality passes; no current browser/device/promotion claim. 480-hop/304 source phase preserved in training and evaluation.')
(out/'plan-before-training.json').write_text(json.dumps(plan,indent=2));(out/'training-sources.json').write_text(json.dumps(sources,indent=2))
for p in [Path(__file__),scripts/'sample-click-model.py',scripts/'impulse-local-loss.py',frozen]:shutil.copyfile(p,out/p.name)
tree=ast.parse(frozen.read_text(encoding='utf-8'));exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in {'read','excerpt','batch','grids'}],type_ignores=[]),str(frozen),'exec'),globals())
speech=[read(r)for r in sources['speech']];noises=[read(r)[:480000]for r in sources['noise']];mouse=[i for i,r in enumerate(sources['noise'])if r['kind']in ['real_mouse','real_trackpad','mouse_click']];length=57600
checkpoint=torch.load(repo/'output/voice-quiet-click-repair-v2-20261021/encoder-1600.pt',map_location='cpu',weights_only=True);teacher=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).cuda().eval();teacher.load_state_dict(checkpoint['model']);teacher.requires_grad_(False)
model=module.SampleClickModel().cuda().train();optimizer=torch.optim.Adam(model.parameters(),lr=3e-4);window=torch.hann_window(960,device='cuda');fine_window=torch.hann_window(480,device='cuda')
history=[];started=time.monotonic();print(json.dumps(dict(steps=800,trainable=sum(p.numel()for p in model.parameters()),architectureChecks=checked)),flush=True)
for step in range(1,801):
 x,s=batch()
 with torch.no_grad():
  long,fine,_=grids(x);h,q=teacher.initial_state(4,'cuda');before=fine_synthesize(teacher(long,h,q,fine_spectrum=fine)[0]);sl,clean_fine,_=grids(s);reference=fine_synthesize(teacher(sl,h,q,fine_spectrum=clean_fine)[0]);n=before.shape[-1]
  # Keep emitted source phase -304..N-304 instead of cutting the304 prefix.
  raw=torch.nn.functional.pad(x,(304,0))[:,:n];clean_raw=torch.nn.functional.pad(s,(304,0))[:,:n]
  features=module.normalize(raw,before);clean_features=module.normalize(clean_raw,reference);noise=raw-clean_raw;mask=losses.support(noise)
 gain=model(features);clean_gain=model(clean_features);output=before*gain;clean_output=reference*clean_gain
 clean=losses.local_voice_error(clean_output-reference,reference)
 noise_identity=losses.local_voice_error(output[1:2]-before[1:2],before[1:2])
 impulse=losses.impulse_error(output[2:]-reference[2:],noise[2:],mask[2:])
 outside=losses.local_voice_error((output[2:]-before[2:])*(1-mask[2:]),before[2:])
 if step==1:assert float(clean.detach())==float(noise_identity.detach())==float(outside.detach())==0
 loss=64*clean+32*noise_identity+32*impulse+32*outside
 assert torch.isfinite(loss);optimizer.zero_grad(set_to_none=True);loss.backward();torch.nn.utils.clip_grad_norm_(model.parameters(),1);optimizer.step()
 if step%100==0:
  row=dict(step=step,seconds=time.monotonic()-started,loss=float(loss.detach()),clean=float(clean.detach()),impulse=float(impulse.detach()),outside=float(outside.detach()));history.append(row);print(json.dumps(row),flush=True)
model=model.cpu().eval();torch.save(model.state_dict(),out/'sample-800.pt');wrapper=module.StepExport(model)
torch.onnx.export(wrapper,(torch.randn(1,2,480),*model.initial_states()),str(out/'sample-800.onnx'),input_names=['features']+['state_'+str(i)for i in range(9)],output_names=['gain']+['next_state_'+str(i)for i in range(9)],opset_version=18,dynamo=False)
(out/'training-result.json').write_text(json.dumps(dict(history=history,seconds=time.monotonic()-started,onnxSha256=sha(out/'sample-800.onnx'),checkpointSha256=sha(out/'sample-800.pt'),planSha256=sha(out/'plan-before-training.json')),indent=2));print('TRAINING COMPLETE',flush=True)
