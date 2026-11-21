"""One fixed localized-loss run, same causal5-tap architecture and frozen base."""
import ast,hashlib,importlib.util,json,shutil,sys,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
repo=Path('D:/RuDiscord_test');scripts=repo/'client/scripts/voice-robustness';base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');out=base/'voice-fine-filter-local-v3-20261022';out.mkdir()
sha=lambda p:hashlib.sha256(Path(p).read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');sys.path.insert(0,str(scripts));from smartnet.model import SmartNetConfig
from click_peak_loss import fine_synthesize
def import_file(name,path):
 spec=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
module=import_file('fine_filter',scripts/'causal-fine-filter-model.py');losses=import_file('local_loss',scripts/'impulse-local-loss.py');checked=losses.checks()
torch.set_num_threads(2);torch.manual_seed(2026102257);rng=np.random.default_rng(2026102257);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
warm=repo/'output/voice-quiet-click-repair-v2-20261021/encoder-1600.pt';assert sha(warm)=='51c55868bbccf29bff950bd8a5648ac7f0239d26fc75de2d1b29189633086748';checkpoint=torch.load(warm,map_location='cpu',weights_only=True);config=SmartNetConfig(**checkpoint['model_config']);model=module.CausalFineFilter(config,checkpoint['model'])
sources=load(base/'voice-overlap-general-20261022/input-sources.json');frozen=base/'voice-overlap-decoder-20261022/train-overlap-decoder.py';assert sha(frozen)==load(frozen.parent/'plan-before-training.json')['trainerSha256']
plan=dict(seed=2026102257,steps=1200,snapshots=[1200],baseCheckpointSha256=sha(warm),
          architectureSourceSha256=sha(scripts/'causal-fine-filter-model.py'),lossSourceSha256=sha(scripts/'impulse-local-loss.py'),trainerSha256=sha(Path(__file__)),
          sourceManifestSha256=sha(base/'voice-overlap-general-20261022/input-sources.json'),batchHelperSha256=sha(frozen),
          baseFrozen=True,auxiliarySpeechAndMemoryExact=True,extraLookaheadSamples=0,taps=5,learningRate=3e-4,
          lossWeights=dict(pairedCleanSpectral=64,pairedClean1msWaveform=128,localizedImpulse=32,outsideImpulseVoice=64,foregroundRegression=64),
          lossChecks=checked,gates=dict(cleanWholeRegressionMaxDb=.2,clean100msRegressionMaxDb=1,quietMixtureRegressionMaxDb=.2,overlapMedianGainMinDb=1,overlapP10RegressionMaxDb=.2,pausePeakRegressionMaxDb=.2),
          scope='One final1200 snapshot, initialized identity from same accepted frozen base, not warm-started from failed800 snapshot. Only public444 speech/139 noise. Paired same speech with/without noise and sample-local impulse target in training only. Frozen16-scene development screen and prior strict gates retained. No private audio, microphone, runtime default or new validation exposure.')
(out/'plan-before-training.json').write_text(json.dumps(plan,indent=2));(out/'training-sources.json').write_text(json.dumps(sources,indent=2))
for p in [Path(__file__),scripts/'causal-fine-filter-model.py',scripts/'causal-fine-filter.ts',scripts/'impulse-local-loss.py',frozen]:shutil.copyfile(p,out/p.name)
tree=ast.parse(frozen.read_text(encoding='utf-8'));names={'read','excerpt','batch','grids','anchor'};exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in names],type_ignores=[]),str(frozen),'exec'),globals())
speech=[read(r)for r in sources['speech']];noises=[read(r)[:480000]for r in sources['noise']];mouse=[i for i,r in enumerate(sources['noise'])if r['kind']in ['real_mouse','real_trackpad','mouse_click']];length=57600
assert torch.cuda.is_available();model=model.cuda().train();model.base.eval();optimizer=torch.optim.Adam(model.filter_head.parameters(),lr=3e-4);window=torch.hann_window(960,device='cuda');fine_window=torch.hann_window(480,device='cuda')
history=[];started=time.monotonic();print(json.dumps(dict(steps=1200,trainable=sum(p.numel()for p in model.parameters()if p.requires_grad),lossChecks=checked)),flush=True)
for step in range(1,1201):
 x,clean_wave=batch();long,fine,raw=grids(x);h,q=model.base.initial_state(4,'cuda');outputs=model(long,h,q,fine);y=outputs[0];before=outputs[5];sl,clean_fine,truth=grids(clean_wave)
 # Paired negatives use the SAME voice/crop as each noisy positive.
 clean_outputs=model(sl,h,q,clean_fine);clean_student=clean_outputs[0];clean_teacher=clean_outputs[5]
 clean_spectral=anchor(clean_student,clean_teacher,truth)
 yp=fine_synthesize(y)[:,304:];cp=fine_synthesize(clean_student)[:,304:];tp=fine_synthesize(clean_teacher)[:,304:];bp=fine_synthesize(before)[:,304:];n=yp.shape[-1]
 noise=(x-clean_wave)[:,:n];mask=losses.support(noise)
 clean_delta=fine_synthesize(clean_student-clean_teacher)[:,304:]
 mixed_delta=fine_synthesize(y-before)[:,304:]
 impulse_delta=fine_synthesize(y-clean_teacher)[:,304:]
 clean_loss=losses.local_voice_error(clean_delta,tp)
 impulse=losses.impulse_error(impulse_delta[2:],noise[2:],mask[2:])
 outside=losses.local_voice_error(mixed_delta[2:]*(1-mask[2:]),bp[2:])
 if step==1:
  assert float(clean_loss.detach())==0 and float(clean_spectral.detach())==0 and float(outside.detach())==0,'Identity initialization must have zero clean/outside penalties'
 voice=truth[2:].square().sum(-1);noise_power=(raw[2:]-truth[2:]).square().sum(-1);fraction=voice/(voice+noise_power+1e-16);scale=(voice.mean(-1)+raw[2:].square().sum(-1).mean(-1)*.001).clamp_min(1e-12)
 regression=((((y[2:]-truth[2:]).square().sum(-1)-(before[2:]-truth[2:]).square().sum(-1)).clamp_min(0)*fraction.sqrt()).mean(-1)/scale).mean()
 loss=64*clean_spectral+128*clean_loss+32*impulse+64*outside+64*regression
 assert torch.isfinite(loss);optimizer.zero_grad(set_to_none=True);loss.backward();torch.nn.utils.clip_grad_norm_(model.filter_head.parameters(),1);optimizer.step()
 if step%100==0:
  row=dict(step=step,seconds=time.monotonic()-started,loss=float(loss.detach()),pairedClean=float(clean_loss.detach()),localizedImpulse=float(impulse.detach()),outside=float(outside.detach()));history.append(row);print(json.dumps(row),flush=True)
model=model.cpu().eval()
for name,v in model.base.state_dict().items():assert torch.equal(v,checkpoint['model'][name]),name
torch.save(dict(model_config=config.to_dict(),model=model.state_dict(),production_candidate=False),out/'filter-1200.pt');export=module.FilterExport(model);h,q=model.base.initial_state(1)
torch.onnx.export(export,(torch.randn(1,1,513,2),h,q,torch.randn(1,1,2,257,2)),str(out/'filter-1200.onnx'),input_names=['spectrum','hidden','previous_log_magnitude','fine_spectrum'],output_names=['enhanced','hidden_out','log_magnitude_out','auxiliary_logits','fine_filter_coefficients'],opset_version=18,dynamo=False)
(out/'training-result.json').write_text(json.dumps(dict(history=history,seconds=time.monotonic()-started,onnxSha256=sha(out/'filter-1200.onnx'),checkpointSha256=sha(out/'filter-1200.pt'),planSha256=sha(out/'plan-before-training.json'),frozenEncoderMemoryAndAuxiliaryExact=True),indent=2));print('TRAINING COMPLETE',flush=True)
