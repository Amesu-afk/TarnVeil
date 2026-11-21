"""One frozen-base, five-tap fine-filter experiment on public sources only."""
import ast,hashlib,importlib.util,json,shutil,subprocess,sys,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch

repo=Path('D:/RuDiscord_test');scripts=repo/'client/scripts/voice-robustness'
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');out=base/'voice-fine-filter-20261022';out.mkdir()
sha=lambda p:hashlib.sha256(Path(p).read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');sys.path.insert(0,str(scripts))
from smartnet.model import SmartNetConfig
from click_peak_loss import fine_synthesize
helper=scripts/'causal-fine-filter-model.py';spec=importlib.util.spec_from_file_location('fine_filter',helper);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
torch.set_num_threads(2);torch.manual_seed(2026102251);rng=np.random.default_rng(2026102251)
torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
warm=repo/'output/voice-quiet-click-repair-v2-20261021/encoder-1600.pt';assert sha(warm)=='51c55868bbccf29bff950bd8a5648ac7f0239d26fc75de2d1b29189633086748'
checkpoint=torch.load(warm,map_location='cpu',weights_only=True);config=SmartNetConfig(**checkpoint['model_config']);model=module.CausalFineFilter(config,checkpoint['model']).eval()
identity=0
with torch.no_grad():
 for level in [1,.01,0]:
  long=torch.randn(1,6,513,2)*.01*level;fine=torch.randn(1,6,2,257,2)*.01*level;h,q=model.base.initial_state(1)
  expected=model.base(long,h,q,fine_spectrum=fine);actual=model(long,h,q,fine)
  identity=max(identity,max(float((a-b).abs().max())for a,b in zip(expected,actual[:4])))
  assert not actual[4].count_nonzero()
assert identity==0
raw=torch.tensor(rng.normal(0,.1,(1,64,257,2)).astype('float32'));enhanced=torch.tensor(rng.normal(0,.02,(1,64,257,2)).astype('float32'));coefficients=torch.tensor(rng.normal(0,.1,(1,64,257,5,2)).astype('float32'))
with torch.no_grad():gold,_=module.apply_filter(enhanced,raw,coefficients)
for name,x in [('raw',raw),('base',enhanced),('coefficients',coefficients),('expected',gold)]:x.numpy().astype('<f4').tofile(out/(name+'.f32'))
(out/'dsp-fixtures.json').write_text(json.dumps(dict(scope='Nonzero5-tap corrections across32 consecutive hops; independent Python full-sequence versus JS ringbuffer, including reset and zero correction.')))
checked=subprocess.run(['node','--experimental-transform-types','--no-warnings',str(scripts/'check-causal-fine-filter.mjs'),str(out)],capture_output=True,text=True,encoding='utf-8')
assert checked.returncode==0,checked.stdout+checked.stderr
dsp_check=json.loads(checked.stdout)
sources=load(base/'voice-overlap-general-20261022/input-sources.json')
frozen=base/'voice-overlap-decoder-20261022/train-overlap-decoder.py';assert sha(frozen)==load(frozen.parent/'plan-before-training.json')['trainerSha256']
plan=dict(seed=2026102251,steps=800,snapshots=[800],taps=5,coefficientBudget=.25,maxCorrectionVsBaseMagnitude=.75,
          baseCheckpointSha256=sha(warm),helperSha256=sha(helper),trainerSha256=sha(Path(__file__)),batchHelperSha256=sha(frozen),
          sourcesSha256=sha(base/'voice-overlap-general-20261022/input-sources.json'),learningRate=3e-4,
          baseWeightsFrozen=True,auxiliarySpeechAndMemoryExact=True,newOnnxOutput='fine_filter_coefficients',
          extraLookaheadSamples=0,extraHistoryFineFrames=4,initialOutputMaxDifference=identity,dspCheck=dsp_check,
          cleanTeacherWeight=256,mixtureCleanTeacherWeight=64,foregroundRegressionWeight=128,
          noiseWeight=8,mixtureVoiceAnchorWeight=16,peakWeight=8,
          gates=dict(cleanWholeRegressionMaxDb=.2,clean100msRegressionMaxDb=1,
                     quietMixtureRegressionMaxDb=.2,overlapMedianGainMinDb=1,overlapP10RegressionMaxDb=.2,pausePeakRegressionMaxDb=.2),
          scope='Research-only frozen accepted base plus learned causal complex residual using current and4 previous5ms fine spectra. Base NN states/auxiliary output unchanged. Public444 speech/139 noise only. One final800 snapshot, no checkpoint selection, private voice, microphone capture or deployed change. Mathematical zero extra lookahead does not prove browser49ms deadlines; NN/transfer/DSP cost must be measured if quality passes.')
(out/'plan-before-training.json').write_text(json.dumps(plan,indent=2));(out/'training-sources.json').write_text(json.dumps(sources,indent=2))
for p in [helper,Path(__file__),scripts/'causal-fine-filter.ts',scripts/'check-causal-fine-filter.mjs',frozen]:shutil.copyfile(p,out/p.name)
tree=ast.parse(frozen.read_text(encoding='utf-8'));names={'read','excerpt','batch','grids','anchor','peak_error'}
exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in names],type_ignores=[]),str(frozen),'exec'),globals())
speech=[read(r)for r in sources['speech']];noises=[read(r)[:480000]for r in sources['noise']];mouse=[i for i,r in enumerate(sources['noise'])if r['kind']in ['real_mouse','real_trackpad','mouse_click']];length=57600
assert torch.cuda.is_available();model=model.cuda().train();model.base.eval();optimizer=torch.optim.Adam(model.filter_head.parameters(),lr=3e-4)
window=torch.hann_window(960,device='cuda');fine_window=torch.hann_window(480,device='cuda')
history=[];started=time.monotonic();print(json.dumps(dict(steps=800,trainable=sum(p.numel()for p in model.parameters()if p.requires_grad),initialIdentity=identity,dspCheck=dsp_check,speechFiles=len(speech),noiseFiles=len(noises))),flush=True)
for step in range(1,801):
 x,clean_wave=batch();long,fine,raw=grids(x);h,q=model.base.initial_state(4,'cuda');outputs=model(long,h,q,fine);y=outputs[0]
 with torch.no_grad():
  previous=model.base(long,h,q,fine_spectrum=fine)[0];sl,clean_fine,truth=grids(clean_wave);clean_teacher=model.base(sl,h,q,fine_spectrum=clean_fine)[0]
 clean=anchor(y[0],previous[0],raw[0]);noise=anchor(y[1],torch.zeros_like(y[1]),raw[1]);to_clean=anchor(y[2:],clean_teacher[2:],raw[2:])
 voice=truth[2:].square().sum(-1);noise_power=(raw[2:]-truth[2:]).square().sum(-1);fraction=voice/(voice+noise_power+1e-16);scale=(voice.mean(-1)+raw[2:].square().sum(-1).mean(-1)*.001).clamp_min(1e-12)
 regression=((((y[2:]-truth[2:]).square().sum(-1)-(previous[2:]-truth[2:]).square().sum(-1)).clamp_min(0)*fraction.sqrt()).mean(-1)/scale).mean()
 preserve=(((y[2:]-previous[2:]).square().sum(-1)*fraction.sqrt()).mean(-1)/scale).mean();peak=peak_error(y[2:],clean_teacher[2:],x[2:]-clean_wave[2:])
 loss=256*clean+8*noise+64*to_clean+128*regression+16*preserve+8*peak
 assert torch.isfinite(loss);optimizer.zero_grad(set_to_none=True);loss.backward();torch.nn.utils.clip_grad_norm_(model.filter_head.parameters(),1);optimizer.step()
 if step%100==0:
  row=dict(step=step,seconds=time.monotonic()-started,loss=float(loss.detach()),clean=float(clean.detach()),toClean=float(to_clean.detach()),regression=float(regression.detach()));history.append(row);print(json.dumps(row),flush=True)
model=model.cpu().eval()
for name,value in model.base.state_dict().items():assert torch.equal(value,checkpoint['model'][name]),name
torch.save(dict(model_config=config.to_dict(),model=model.state_dict(),baseCheckpointSha256=sha(warm),production_candidate=False),out/'filter-800.pt')
export=module.FilterExport(model);h,q=model.base.initial_state(1)
torch.onnx.export(export,(torch.randn(1,1,513,2),h,q,torch.randn(1,1,2,257,2)),str(out/'filter-800.onnx'),input_names=['spectrum','hidden','previous_log_magnitude','fine_spectrum'],output_names=['enhanced','hidden_out','log_magnitude_out','auxiliary_logits','fine_filter_coefficients'],opset_version=18,dynamo=False)
(out/'training-result.json').write_text(json.dumps(dict(history=history,seconds=time.monotonic()-started,onnxSha256=sha(out/'filter-800.onnx'),checkpointSha256=sha(out/'filter-800.pt'),planSha256=sha(out/'plan-before-training.json'),frozenEncoderMemoryAndAuxiliaryExact=True),indent=2));print('TRAINING COMPLETE',flush=True)
