"""One decoder-only SmartNet experiment with a clean-speech teacher target.

Encoder/recurrent/auxiliary states remain frozen, including speech probabilities.
No private audio or development targets are used for training.
"""
import hashlib,json,os,shutil,sys,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch

repo=Path(__file__).resolve().parents[3];scripts=Path(__file__).parent
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
out=base/'voice-overlap-decoder-20261022';out.mkdir()
sha=lambda p:hashlib.sha256(Path(p).read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
project=Path('E:/TarnVeil_GTCRN_Training/smartnet');sys.path.insert(0,str(project));sys.path.insert(0,str(scripts))
from smartnet.model import SmartNetConfig,TarnVeilSmartNet
from smartnet.export_onnx import SubframeExport
from click_peak_loss import fine_synthesize
torch.set_num_threads(2);torch.manual_seed(2026102243);rng=np.random.default_rng(2026102243)
torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
assert torch.cuda.is_available()
warm=repo/'output/voice-quiet-click-repair-v2-20261021/encoder-1600.pt'
assert sha(warm)=='51c55868bbccf29bff950bd8a5648ac7f0239d26fc75de2d1b29189633086748'
checkpoint=torch.load(warm,map_location='cpu',weights_only=True);config=SmartNetConfig(**checkpoint['model_config'])
model=TarnVeilSmartNet(config).eval();model.load_state_dict(checkpoint['model']);teacher=TarnVeilSmartNet(config).eval();teacher.load_state_dict(checkpoint['model'])
trainable=[]
for name,p in model.named_parameters():
 p.requires_grad_(name.startswith(('decoder1.','decoder2.','decoder3.','mask_head.')))
 if p.requires_grad:trainable.append(name)
for p in teacher.parameters():p.requires_grad_(False)
sources=load(repo/'output/voice-click-coverage-20261021/training-sources.json')
known_speakers=set();known_noise=set()
for c in [repo/'output/voice-quiet-click-repair-20261021/development/click',base/'voice-click-fused-reserve-20261022/click']:
 m=load(c/'cases.json');known_speakers.update(r['speaker']for r in m['cases'])
 for r in m['cases']:
  if r['kind']=='mixture':known_noise.add(sha(c/r['noise']))
assert not known_speakers&{r['speaker']for r in sources['speech']}
assert not known_noise&{r['sha256']for r in sources['noise']}
plan=dict(steps=400,snapshots=[400],seed=2026102243,warmStartSha256=sha(warm),
          sourcesSha256=sha(repo/'output/voice-click-coverage-20261021/training-sources.json'),
          trainerSha256=sha(Path(__file__)),lossHelperSha256=sha(scripts/'click_peak_loss.py'),
          trainableNames=trainable,encoderAndMemoryFrozen=True,auxiliaryFrozen=True,
          architectureChanged=False,extraLookaheadSamples=0,runtimeModels=1,contextSeconds=1.2,
          learningRates=dict(decoder=1e-6,allComplexMaskRows=2e-5),
          lossWeights=dict(cleanTeacher=256,noiseToZero=8,mixtureToCleanTeacher=16,
                           foregroundRegression=128,mixtureVoiceAnchor=16,mixtureErrorPeak=4),
          sampling='Public source-disjoint data. Clean/noise-only/normal-overlap/quiet-overlap.80percent recorded mouse/trackpad,20percent other recorded mechanical noise; random0.6-1.6speed noise only, zero prefixes, levels -36..6dB.',
          development='One fixed final400 snapshot; use known68 development only. No selection from multiple checkpoints. Full independent validation/browser/listening required if development passes.',
          gates=dict(cleanWholeRegressionMaxDb=.2,cleanWorst100msRegressionMaxDb=1,
                     quietMixtureWholeRegressionMaxDb=.2,overlapEventMedianGainMinDb=1,
                     overlapEventP10RegressionMaxDb=.2),
          boundary='Research only. Student mixture target is frozen teacher on separately clean public speech, not raw teacher mixture. Clean target used only in training/scorer. No personal voice, recapture, changes to shipped model, DSP, levels or thresholds.')
(out/'plan-before-training.json').write_text(json.dumps(plan,indent=2));(out/'training-sources.json').write_text(json.dumps(sources,indent=2))
for p in [Path(__file__),scripts/'click_peak_loss.py']:shutil.copyfile(p,out/p.name)
def read(row):
 p=Path(row['path']);assert sha(p)==row['sha256'];x,sr=sf.read(p,dtype='float32',always_2d=True);assert sr==48000 and np.isfinite(x).all();return x.mean(1)
speech=[read(r)for r in sources['speech']];noises=[read(r)[:480000]for r in sources['noise']]
mouse=[i for i,r in enumerate(sources['noise'])if r['kind']in ['real_mouse','real_trackpad','mouse_click']]
length=57600
def excerpt(wave,n,event=False):
 if event:
  hits=np.flatnonzero(abs(wave)>.2*np.max(abs(wave)));center=int(rng.choice(hits));start=int(np.clip(center-int(rng.integers(n//5,4*n//5)),0,max(0,len(wave)-n)))
 else:start=int(rng.integers(max(1,len(wave)-n+1)))
 x=wave[start:start+n].copy();return np.pad(x,(0,max(0,n-len(x))))
def batch():
 raw=[];targets=[]
 for i in range(4):
  lead=int(rng.choice([0,4800,14400]));n=length-lead;s=excerpt(speech[int(rng.integers(len(speech)))],n);s*=.2/max(np.max(abs(s)),1e-6)
  index=int(rng.choice(mouse))if rng.random()<.8 else int(rng.integers(len(noises)));speed=float(rng.uniform(.6,1.6));z=excerpt(noises[index],int(n*speed)+2,True);noise=np.interp(np.arange(n)*speed,np.arange(len(z)),z).astype('float32');noise*=float(rng.uniform(.012,.12))/max(np.max(abs(noise)),1e-6)
  if i==0:noise.fill(0)
  if i==1:s.fill(0)
  level=float(rng.choice([-18,-24,-30,-36]))if i==3 or(i==0 and rng.random()<.8)else float(rng.choice([-6,0,6]));g=10**(level/20)
  raw.append(np.pad((s+noise)*g,(lead,0)));targets.append(np.pad(s*g,(lead,0)))
 return torch.tensor(np.array(raw),device='cuda'),torch.tensor(np.array(targets),device='cuda')
model=model.cuda().train();teacher=teacher.cuda().eval()
optimizer=torch.optim.AdamW([dict(params=[p for n,p in model.named_parameters()if p.requires_grad and n.startswith('decoder')],lr=1e-6),dict(params=list(model.mask_head.parameters()),lr=2e-5)],weight_decay=0)
window=torch.hann_window(960,device='cuda');fine_window=torch.hann_window(480,device='cuda')
def grids(x):
 long=torch.view_as_real(torch.stft(torch.nn.functional.pad(x,(544,0)),1024,480,960,window,center=False,return_complex=True).transpose(1,2));fine=torch.view_as_real(torch.stft(torch.nn.functional.pad(x,(304,0)),512,240,480,fine_window,center=False,return_complex=True).transpose(1,2));return long,fine.reshape(len(x),-1,2,257,2),fine
def anchor(y,reference,raw):
 err=(y-reference).square().sum(-1).mean(-1);scale=(reference.square().sum(-1).mean(-1)+raw.square().sum(-1).mean(-1)*.0001).clamp_min(1e-12);v=torch.log1p(err/scale);return v.mean()+.5*v.topk(max(1,v.shape[-1]//10),dim=-1).values.mean()
def peak_error(y,target,wave):
 error=fine_synthesize(y-target)[:,304:];n=(error.shape[-1]//480)*480
 scale=wave.square().mean(-1).sqrt().clamp_min(1e-7)
 peaks=error[:,:n].reshape(len(error),-1,480).abs().amax(-1)/scale[:,None]
 return torch.log1p(peaks.square()).mean()
history=[];started=time.monotonic()
print(json.dumps(dict(steps=400,trainable=sum(p.numel()for p in model.parameters()if p.requires_grad),speech=len(speech),noise=len(noises),GPU=torch.cuda.get_device_name(0))),flush=True)
for step in range(1,401):
 x,clean_wave=batch();long,fine,raw=grids(x);h,q=model.initial_state(4,'cuda');y=model(long,h,q,fine_spectrum=fine)[0]
 with torch.no_grad():
  previous=teacher(long,h,q,fine_spectrum=fine)[0];sl,sf,truth=grids(clean_wave);clean_teacher=teacher(sl,h,q,fine_spectrum=sf)[0]
 clean=anchor(y[0],previous[0],raw[0]);noise=anchor(y[1],torch.zeros_like(y[1]),raw[1])
 to_clean=anchor(y[2:],clean_teacher[2:],raw[2:])
 voice=truth[2:].square().sum(-1);noise_power=(raw[2:]-truth[2:]).square().sum(-1);fraction=voice/(voice+noise_power+1e-16)
 scale=(voice.mean(-1)+raw[2:].square().sum(-1).mean(-1)*.001).clamp_min(1e-12)
 regression=((((y[2:]-truth[2:]).square().sum(-1)-(previous[2:]-truth[2:]).square().sum(-1)).clamp_min(0)*fraction.sqrt()).mean(-1)/scale).mean()
 preserve=(((y[2:]-previous[2:]).square().sum(-1)*fraction.sqrt()).mean(-1)/scale).mean()
 peak=peak_error(y[2:],clean_teacher[2:],x[2:]-clean_wave[2:])
 loss=256*clean+8*noise+16*to_clean+128*regression+16*preserve+4*peak
 assert torch.isfinite(loss)
 optimizer.zero_grad(set_to_none=True);loss.backward();torch.nn.utils.clip_grad_norm_([p for p in model.parameters()if p.requires_grad],.3);optimizer.step()
 if step%50==0:
  row=dict(step=step,seconds=time.monotonic()-started,loss=float(loss.detach()),cleanTeacher=float(clean.detach()),toCleanTeacher=float(to_clean.detach()),regression=float(regression.detach()),peak=float(peak.detach()));history.append(row);print(json.dumps(row),flush=True)
state={k:v.detach().cpu()for k,v in model.state_dict().items()}
for k,v in state.items():
 if not k.startswith(('decoder1.','decoder2.','decoder3.','mask_head.')):assert torch.equal(v,checkpoint['model'][k]),k
path=out/'decoder-400.pt';torch.save(dict(model_config=config.to_dict(),model=state,step=400,production_candidate=False),path)
exported=TarnVeilSmartNet(config).eval();exported.load_state_dict(state);wrapper=SubframeExport(exported,None);h,q=exported.initial_state(1);onnx=out/'decoder-400.onnx'
torch.onnx.export(wrapper,(torch.randn(1,1,513,2),h,q,torch.randn(1,1,2,257,2)),str(onnx),input_names=['spectrum','hidden','previous_log_magnitude','fine_spectrum'],output_names=['enhanced','hidden_out','log_magnitude_out','auxiliary_logits'],opset_version=18,dynamo=False)
(out/'training-result.json').write_text(json.dumps(dict(history=history,seconds=time.monotonic()-started,onnxSha256=sha(onnx),checkpointSha256=sha(path),planSha256=sha(out/'plan-before-training.json'),frozenEncoderMemoryAndAuxiliaryExact=True),indent=2));print('TRAINING COMPLETE',flush=True)
