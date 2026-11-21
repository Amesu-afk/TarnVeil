"""Original-v54 encoder fine-tuning; no runtime gain or architecture changes."""
import argparse,hashlib,json,os,random,re,shutil,sys,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import onnx
import onnxruntime as ort

p=argparse.ArgumentParser();p.add_argument('--output',required=True);p.add_argument('--steps',type=int,default=800);p.add_argument('--context-seconds',type=float,default=.8);p.add_argument('--preserve-strength',type=float,default=1.);p.add_argument('--train-context',action='store_true');a=p.parse_args()
if a.steps<=0 or not .5<=a.context_seconds<=4 or not 1<=a.preserve_strength<=256:p.error('Invalid bounded training parameters')
repo=Path(__file__).resolve().parents[3];project=Path('E:/TarnVeil_GTCRN_Training/smartnet');out=Path(a.output).resolve();out.mkdir(parents=True,exist_ok=True)
if (out/'selection.json').exists():raise RuntimeError('Choose fresh output')
if shutil.disk_usage(out).free<800*1024**2:raise RuntimeError('Need800MiB free; no automatic cleanup')
sys.path.insert(0,str(project));from smartnet.model import SmartNetConfig,TarnVeilSmartNet
from smartnet.export_onnx import SubframeExport
torch.set_num_threads(2);torch.manual_seed(2026102109);rng=np.random.default_rng(2026102109)
torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
if not torch.cuda.is_available():raise RuntimeError('Local CUDA required')
sha=lambda p:hashlib.sha256(Path(p).read_bytes()).hexdigest()
parent_path=project/'runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt';parent=torch.load(parent_path,map_location='cpu',weights_only=True);config=SmartNetConfig(**parent['model_config'])
model=TarnVeilSmartNet(config).eval();model.load_state_dict(parent['model']);teacher=TarnVeilSmartNet(config).eval();teacher.load_state_dict(parent['model'])
options=ort.SessionOptions();options.intra_op_num_threads=1;options.inter_op_num_threads=1
reference=ort.InferenceSession(str(repo/'client/smartnet-assets/smartnet-v54-psa.onnx'),options,providers=['CPUExecutionProvider']);parity=[]
for level in [1,.03125,0]:
 long=rng.normal(0,.1,(1,1,513,2)).astype('float32')*level;fine=rng.normal(0,.1,(1,1,2,257,2)).astype('float32')*level;h,q=model.initial_state(1)
 feed={'spectrum':long,'fine_spectrum':fine,'hidden':h.numpy(),'previous_log_magnitude':q.numpy()};gold=reference.run(None,feed)
 with torch.no_grad():actual=model(torch.from_numpy(long),h,q,fine_spectrum=torch.from_numpy(fine))
 error=max(float(np.max(abs(v.numpy()-g)))for v,g in zip(actual[:3],gold[:3]));parity.append({'level':level,'maxDifference':error});assert error<2e-5
del reference

def read(path):
 x,sr=sf.read(path,dtype='float32',always_2d=True);assert sr==48000 and np.isfinite(x).all();return x.mean(1)
def canonical(path):
 stem=Path(path).stem;match=re.search(r'(?:esc50_)?(\d+-\d+-[AB]-31)',stem)
 if match:return match.group(1)
 named=re.search(r'(freesound|bigsoundbank)_(\d+)',stem)
 return named.group(0)if named else re.sub(r'(_48k_mono|\.wav)$','',stem)
excluded_noise=set();eval_manifests=[]
for folder in ['output/voice-robustness-20261018/click','output/voice-robustness-20261018/click-holdout/click']:
 manifest=repo/folder/'cases.json';data=json.loads(manifest.read_text(encoding='utf-8'));eval_manifests.append({'path':str(manifest),'sha256':sha(manifest)})
 for c in data['cases']:
  if 'noiseSource'in c:excluded_noise.add(canonical(c['noiseSource']))
fresh_names=['bigsoundbank_1740_macbook_trackpad_simple_click_48k_mono.wav','esc50_5-237315-A-31_48k_mono.wav','freesound_125377_48k_mono.wav','freesound_137397_48k_mono.wav']
excluded_noise.update(map(canonical,fresh_names));fresh_speakers=['p268','p269','p270']
speech=[];speech_sources=[]
folders=[f for f in sorted((project/'data/vctk48').iterdir())if f.is_dir()and f.name.startswith('p')and 280<=int(f.name[1:])<=315]
random.Random(2026102109).shuffle(folders)
for folder in folders[:12]:
 for file in sorted(folder.glob('*_mic1.wav'))[:5]:
  x=read(file)
  if len(x)>=12000 and np.max(abs(x))>1e-3:speech.append(x);speech_sources.append({'path':str(file),'sha256':sha(file),'speaker':folder.name})
noise=[];noise_sources=[]
for kind in ['mouse_click','computer_keyboard','typing']:
 paths=sorted((project/'data/mechanical48/train'/kind).glob('*.wav'));random.Random(2026102109).shuffle(paths)
 for file in paths:
  if canonical(file)in excluded_noise:continue
  x=read(file)[:48000*10]
  if len(x)<4800 or np.max(abs(x))<1e-4:continue
  noise.append(x);noise_sources.append({'path':str(file),'sha256':sha(file),'kind':kind,'sourceId':canonical(file)})
  if sum(s['kind']==kind for s in noise_sources)>=24:break
assert len(speech)>=30 and len(noise)>=16 and not({s['speaker']for s in speech_sources}&set(fresh_speakers))
assert not({s['sourceId']for s in noise_sources}&excluded_noise)
sources={'speech':speech_sources,'noise':noise_sources,'evaluationManifests':eval_manifests,'excludedNoiseIds':sorted(excluded_noise),'freshSpeakers':fresh_speakers,'freshNoiseNames':fresh_names,'boundary':'File/source-disjoint new fine-tuning; original v54 exposure unknown. Public recordings only; no personal takes.'}
(out/'training-sources.json').write_text(json.dumps(sources,indent=2),encoding='utf-8')
trainable=[]
for name,parameter in model.named_parameters():
 parameter.requires_grad_(name.startswith(('encoder1.','encoder2.','encoder3.','encoder4.'))or(a.train_context and name.startswith(('to_recurrent.','recurrent.','from_recurrent.','band_in.','band_out.'))))
 if parameter.requires_grad:trainable.append(name)
snapshots=sorted(set([min(200,a.steps),a.steps]));selection={'seed':2026102109,'steps':a.steps,'snapshots':snapshots,'parentSha256':sha(parent_path),'shippedModelSha256':sha(repo/'client/smartnet-assets/smartnet-v54-psa.onnx'),'trainingScriptSha256':sha(__file__),'trainingSourcesSha256':sha(out/'training-sources.json'),'trainableNames':trainable,'trainableParameters':sum(p.numel()for p in model.parameters()if p.requires_grad),'architectureChanged':False,'runtimeInputGain':False,'extraLookaheadSamples':0,'developmentGate':{'clean100msErrorRegressionMaxDb':.2,'speechWindowErrorRegressionMaxDb':.2,'medianQuietPausePeakImprovementMinDb':3},'boundary':'Freeze before training. Development has already been reused by earlier work. Fresh voices/noises remain excluded from selection until a candidate passes development. No promotion on proxy metrics.'}
selection.update({'contextSeconds':a.context_seconds,'preservationStrength':a.preserve_strength,'contextLayersTrainable':a.train_context,'learningRate':1e-6 if a.train_context else 3e-6})
(out/'selection.json').write_text(json.dumps(selection,indent=2),encoding='utf-8')
print(json.dumps({'parentParity':parity,'trainingSpeech':len(speech),'trainingNoise':len(noise),'GPU':torch.cuda.get_device_name(0),'trainableParameters':selection['trainableParameters']}),flush=True)
device='cuda';model=model.to(device).train();teacher=teacher.to(device).eval()
for v in teacher.parameters():v.requires_grad_(False)
optimizer=torch.optim.AdamW([v for v in model.parameters()if v.requires_grad],lr=selection['learningRate'],weight_decay=0)
length=round(a.context_seconds*100)*480;window=torch.hann_window(960,device=device);fine_window=torch.hann_window(480,device=device)
def grids(wave):
 long=torch.view_as_real(torch.stft(torch.nn.functional.pad(wave,(544,0)),1024,480,960,window,center=False,return_complex=True).transpose(1,2))
 fine=torch.view_as_real(torch.stft(torch.nn.functional.pad(wave,(304,0)),512,240,480,fine_window,center=False,return_complex=True).transpose(1,2))
 return long,fine.reshape(len(wave),-1,2,257,2),fine
def excerpt(wave,event=False):
 if event:
  hits=np.flatnonzero(abs(wave)>.2*np.max(abs(wave)));center=int(rng.choice(hits));start=int(np.clip(center-int(rng.integers(length//5,4*length//5)),0,max(0,len(wave)-length)))
 else:start=int(rng.integers(0,max(1,len(wave)-length+1)))
 x=wave[start:start+length].copy();return np.pad(x,(0,max(0,length-len(x))))
def batch():
 mixtures=[];targets=[];levels=[]
 for i in range(4):
  s=excerpt(speech[int(rng.integers(len(speech)))]);s*=.2/max(float(np.max(abs(s))),1e-6)
  n=excerpt(noise[int(rng.integers(len(noise)))],True);n*=float(rng.uniform(.012,.1))/max(float(np.max(abs(n))),1e-6)
  if i==0:n.fill(0)
  elif i==1:s.fill(0)
  elif i==3 and rng.random()<.5:n.fill(0)
  db=float(rng.choice([-18,-24,-30,-36,-42]))if i<3 else 0.;level=10**(db/20)
  mixtures.append(s+n);targets.append(s);levels.append(level)
 return torch.tensor(np.array(mixtures),device=device),torch.tensor(np.array(targets),device=device),torch.tensor(levels,device=device)
def atomic_checkpoint(path,data):
 temporary=path.with_suffix(path.suffix+'.tmp')
 with temporary.open('wb')as f:torch.save(data,f);f.flush();os.fsync(f.fileno())
 temporary.replace(path)
history=[];started=time.monotonic()
for step in range(1,a.steps+1):
 hot,target,levels=batch();x=hot*levels[:,None];s=target*levels[:,None];long,fine,raw=grids(x);_,_,truth=grids(s);hl,hf,_=grids(hot);h,q=model.initial_state(4,device)
 enhanced=model(long,h,q,fine_spectrum=fine)[0]
 with torch.no_grad():
  old=teacher(long,h,q,fine_spectrum=fine)[0];loud=teacher(hl,h,q,fine_spectrum=hf)[0]*levels[:,None,None,None]
 voice=truth.square().sum(-1);noise_power=(raw-truth).square().sum(-1);mix=raw.square().sum(-1)
 scale=torch.maximum(voice.mean(-1),mix.mean(-1)*.05).clamp_min(1e-14)
 dominance=noise_power/(noise_power+voice+scale[...,None]*.001)
 error=(enhanced-truth).square().sum(-1);old_error=(old-truth).square().sum(-1)
 supervised=((error*(1+4*dominance)).mean(-1)/scale)[1:3].mean()
 distillation=(((enhanced-loud).square().sum(-1)*dominance).mean(-1)/scale)[1:3].mean()
 clean_anchor=((enhanced[0]-old[0]).square().sum(-1).mean(-1)/scale[0]).mean()
 normal_anchor=((enhanced[3]-old[3]).square().sum(-1).mean(-1)/scale[3]).mean()
 voice_regression=((error-old_error).clamp_min(0)*(1-dominance)).mean(-1)/scale
 loss=supervised+.75*distillation+a.preserve_strength*(16*clean_anchor+12*normal_anchor+8*voice_regression.mean())
 if not torch.isfinite(loss):raise RuntimeError('Nonfinite loss')
 optimizer.zero_grad(set_to_none=True);loss.backward();torch.nn.utils.clip_grad_norm_([v for v in model.parameters()if v.requires_grad],.3);optimizer.step()
 if step%25==0:
  row={'step':step,'loss':float(loss.detach()),'seconds':time.monotonic()-started,'cleanAnchor':float(clean_anchor.detach()),'normalAnchor':float(normal_anchor.detach())};history.append(row);print(json.dumps(row),flush=True)
 if step in snapshots:
  state={k:v.detach().cpu()for k,v in model.state_dict().items()};path=out/f'encoder-{step}.pt';atomic_checkpoint(path,{'model_config':config.to_dict(),'model':state,'step':step,'parent':str(parent_path),'production_candidate':False})
  exported=TarnVeilSmartNet(config).eval();exported.load_state_dict(state);wrapper=SubframeExport(exported,None);eh,eq=exported.initial_state(1);onnx_path=out/f'encoder-{step}.onnx';temporary=out/f'encoder-{step}.tmp.onnx'
  torch.onnx.export(wrapper,(torch.randn(1,1,513,2),eh,eq,torch.randn(1,1,2,257,2)),str(temporary),input_names=['spectrum','hidden','previous_log_magnitude','fine_spectrum'],output_names=['enhanced','hidden_out','log_magnitude_out','auxiliary_logits'],opset_version=18,dynamo=False)
  onnx.checker.check_model(onnx.load(temporary));temporary.replace(onnx_path)
  print(json.dumps({'exportedStep':step,'onnxSha256':sha(onnx_path),'checkpointSha256':sha(path)}),flush=True)
  del exported,wrapper
(out/'training-result.json').write_text(json.dumps({'selectionSha256':sha(out/'selection.json'),'parentParity':parity,'history':history,'seconds':time.monotonic()-started,'productionChanged':False},indent=2),encoding='utf-8')
