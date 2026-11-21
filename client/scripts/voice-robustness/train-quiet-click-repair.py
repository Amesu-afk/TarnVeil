"""Repair normal-level behaviour from accepted v2, retaining its quiet outputs.

Two frozen teachers are used during training only. Runtime remains one original
v54 architecture, unchanged decoder/GRU, original 480/240 causal analysis grids.
"""
import argparse,hashlib,json,os,random,shutil,sys,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import onnx
p=argparse.ArgumentParser();p.add_argument('--output',default='output/voice-quiet-click-repair-20261021');p.add_argument('--steps',type=int,default=400);p.add_argument('--learning-rate',type=float,default=5e-7);p.add_argument('--quiet-weight',type=float,default=32);p.add_argument('--warm-start');a=p.parse_args();assert 1<=a.steps<=4000 and 1e-8<=a.learning_rate<=3e-6 and 1<=a.quiet_weight<=512
repo=Path(__file__).resolve().parents[3];project=Path('E:/TarnVeil_GTCRN_Training/smartnet');out=(repo/a.output).resolve();source=repo/'output/voice-quiet-click-model-v2-20261021';validation=repo/'output/voice-quiet-click-validation-20261021'
sha=lambda p:hashlib.sha256(Path(p).read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
assert not out.exists(), 'Fresh output required; no overwrite or automatic resume'
assert shutil.disk_usage(repo).free>600*1024**2,'Preserve existing artifacts; no cleanup'
sys.path.insert(0,str(project));from smartnet.model import SmartNetConfig,TarnVeilSmartNet
from smartnet.export_onnx import SubframeExport
torch.set_num_threads(2);torch.manual_seed(2026102117);rng=np.random.default_rng(2026102117);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
assert torch.cuda.is_available()
parent_path=project/'runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt';warm=Path(a.warm_start).resolve()if a.warm_start else source/'encoder-800.pt'
assert sha(source/'encoder-800.onnx')=='76689ce94ef8af8c8b79b44139f89595ac61c55be9632178a6178cb6ca892b3e'
parent=torch.load(parent_path,map_location='cpu',weights_only=True);accepted=torch.load(source/'encoder-800.pt',map_location='cpu',weights_only=True);start=torch.load(warm,map_location='cpu',weights_only=True);config=SmartNetConfig(**parent['model_config']);assert accepted['model_config']==start['model_config']==parent['model_config']
assert all(torch.equal(v,parent['model'][k])for k,v in start['model'].items()if not k.startswith('encoder'))
model=TarnVeilSmartNet(config).eval();model.load_state_dict(start['model']);normal_teacher=TarnVeilSmartNet(config).eval();normal_teacher.load_state_dict(parent['model']);quiet_teacher=TarnVeilSmartNet(config).eval();quiet_teacher.load_state_dict(accepted['model'])
trainable=[]
for name,param in model.named_parameters():
 param.requires_grad_(name.startswith(('encoder1.','encoder2.','encoder3.','encoder4.')))
 if param.requires_grad:trainable.append(name)
sources=load(source/'training-sources.json');fresh_names=['freesound_108450_48k_mono.wav','freesound_151715_48k_mono.wav','freesound_152965_48k_mono.wav','freesound_153093_48k_mono.wav'];fresh_speakers=['p273','p274','p275'];noise_root=repo/'smartnet/datasets/curated48/extracted/mouse_click_cc0/wav48/test';fresh_noise=[{'path':str(noise_root/n),'sha256':sha(noise_root/n)}for n in fresh_names]
assert not {r['sha256']for r in sources['speech']+sources['noise']}&{r['sha256']for r in fresh_noise}
assert not {r['speaker']for r in sources['speech']}&set(fresh_speakers)
assert all((project/'data/vctk48'/speaker).is_dir()for speaker in fresh_speakers)
out.mkdir();shutil.copyfile(__file__,out/'trainer-frozen.py');shutil.copyfile(source/'training-sources.json',out/'training-sources.json')
feedback={'candidateSha256':sha(source/'encoder-800.onnx'),'userQuote':'Речь сохранилась в обоих','scope':'Only listening/02-clean-quiet-speech and listening/03-quiet-overlap-worst, quiet p268 clean and p269 mouse1 overlap. Not all cases, normal clicks, physical capture or publication.','examples':[{'path':str(validation/'listening'/n/'AB.wav'),'sha256':sha(validation/'listening'/n/'AB.wav')}for n in ['02-clean-quiet-speech','03-quiet-overlap-worst']]}
(validation/'human-feedback-followup.json').write_text(json.dumps(feedback,ensure_ascii=False,indent=2),encoding='utf-8');(out/'human-feedback.json').write_text(json.dumps(feedback,ensure_ascii=False,indent=2),encoding='utf-8')
selection={'seed':2026102117,'steps':400,'snapshots':[400],'contextSeconds':1.2,'learningRate':5e-7,'parentSha256':sha(parent_path),'warmStartSha256':sha(warm),'quietTeacherOnnxSha256':sha(source/'encoder-800.onnx'),'trainingScriptSha256':sha(__file__),'trainingSourcesSha256':sha(out/'training-sources.json'),'trainableNames':trainable,'architectureChanged':False,'runtimeInputGain':False,'extraLookaheadSamples':0,'runtimeModels':1,'normalTeacher':'original-v54','quietTeacher':'fixed-v2-encoder800','lossWeights':{'normalClean':16,'normalNoise':32,'normalMixture':16,'quietRetention':32},'freshSpeakers':fresh_speakers,'freshNoiseNames':fresh_names,'freshNoiseHashes':fresh_noise,'developmentPlan':'Retain old 8 development scenes. The previously frozen30-scene v2 validation stays historical evidence for v2. For this NEW stage its failures are known and results are labelled reused development, never fresh or promotion evidence. No repair-source waveforms are drawn from these tests. One final400-step snapshot, no checkpoint selection.','repairGate':{'normalPauseWorstPeakRegressionMaxDb':.2,'normalSpeechWorstErrorRegressionMaxDb':.2,'quietPauseWorstPeakRegressionVsAcceptedMaxDb':1.,'quietCleanWholeErrorRegressionVsAcceptedMaxDb':.2,'quietSpeechWholeErrorRegressionVsAcceptedMaxDb':.2},'freshBoundary':'Reserved before training, excluded by source hash and speaker from this fine-tuning. Do not generate or score until the repair gate passes. Original-v54 and older experiment exposure unknown. Original strict waveform gates remain separately reported, never waived.'}
selection.update({'steps':a.steps,'snapshots':[a.steps],'learningRate':a.learning_rate,'quietTeacherCheckpointSha256':sha(source/'encoder-800.pt')});selection['lossWeights']['quietRetention']=a.quiet_weight;selection['developmentPlan']=selection['developmentPlan'].replace('final400-step',f'final{a.steps}-step')
(out/'selection.json').write_text(json.dumps(selection,indent=2),encoding='utf-8')
def read(row):
 path=Path(row['path']);assert sha(path)==row['sha256'];x,sr=sf.read(path,dtype='float32',always_2d=True);assert sr==48000 and np.isfinite(x).all();return x.mean(1)
speech=[read(r)for r in sources['speech']];noise=[read(r)[:480000]for r in sources['noise']]
device='cuda';model=model.to(device).train();normal_teacher=normal_teacher.to(device).eval();quiet_teacher=quiet_teacher.to(device).eval()
for teacher in [normal_teacher,quiet_teacher]:
 for param in teacher.parameters():param.requires_grad_(False)
optimizer=torch.optim.AdamW([v for v in model.parameters()if v.requires_grad],lr=selection['learningRate'],weight_decay=0)
length=57600;window=torch.hann_window(960,device=device);fine_window=torch.hann_window(480,device=device)
def excerpt(wave,event=False):
 if event:
  hits=np.flatnonzero(abs(wave)>.2*np.max(abs(wave)));center=int(rng.choice(hits));start=int(np.clip(center-int(rng.integers(length//5,4*length//5)),0,max(0,len(wave)-length)))
 else:start=int(rng.integers(0,max(1,len(wave)-length+1)))
 x=wave[start:start+length].copy();return np.pad(x,(0,max(0,length-len(x))))
def batch():
 clips=[]
 # Explicit clean / noise-only / overlap at BOTH loudness families.
 for i in range(6):
  s=excerpt(speech[int(rng.integers(len(speech)))]);s*=.2/max(float(np.max(abs(s))),1e-6)
  n=excerpt(noise[int(rng.integers(len(noise)))],True);n*=float(rng.uniform(.012,.1))/max(float(np.max(abs(n))),1e-6)
  if i%3==0:n.fill(0)
  elif i%3==1:s.fill(0)
  level=10**(float(rng.choice([-6,0,6]))/20)if i<3 else 10**(float(rng.choice([-18,-24,-30,-36]))/20)
  clips.append((s+n)*level)
 return torch.tensor(np.array(clips),device=device)
def grids(x):
 long=torch.view_as_real(torch.stft(torch.nn.functional.pad(x,(544,0)),1024,480,960,window,center=False,return_complex=True).transpose(1,2))
 fine=torch.view_as_real(torch.stft(torch.nn.functional.pad(x,(304,0)),512,240,480,fine_window,center=False,return_complex=True).transpose(1,2))
 return long,fine.reshape(len(x),-1,2,257,2),fine
def normalized_error(y,ref,raw,floor):
 err=(y-ref).square().sum(-1).mean(-1);scale=(ref.square().sum(-1).mean(-1)+raw.square().sum(-1).mean(-1)*floor).clamp_min(1e-12)
 v=torch.log1p(err/scale);return v.mean()+.5*v.topk(max(1,v.shape[-1]//10),dim=-1).values.mean()
history=[];started=time.monotonic();print(json.dumps({'trainingSpeech':len(speech),'trainingNoise':len(noise),'steps':selection['steps'],'GPU':torch.cuda.get_device_name(0),'selectionSha256':sha(out/'selection.json')}),flush=True)
for step in range(1,selection['steps']+1):
 long,fine,raw=grids(batch());h,q=model.initial_state(6,device);enhanced=model(long,h,q,fine_spectrum=fine)[0]
 with torch.no_grad():
  nh,nq=normal_teacher.initial_state(3,device);normal=normal_teacher(long[:3],nh,nq,fine_spectrum=fine[:3])[0];qh,qq=quiet_teacher.initial_state(3,device);quiet=quiet_teacher(long[3:],qh,qq,fine_spectrum=fine[3:])[0]
 terms=[normalized_error(enhanced[i],normal[i],raw[i],1e-6 if i==1 else .001)for i in range(3)];retain=normalized_error(enhanced[3:],quiet,raw[3:],.0001);loss=16*terms[0]+32*terms[1]+16*terms[2]+a.quiet_weight*retain
 assert torch.isfinite(loss)
 optimizer.zero_grad(set_to_none=True);loss.backward();torch.nn.utils.clip_grad_norm_([v for v in model.parameters()if v.requires_grad],.3);optimizer.step()
 if step%25==0:
  row={'step':step,'seconds':time.monotonic()-started,'loss':float(loss.detach()),'normalClean':float(terms[0].detach()),'normalNoise':float(terms[1].detach()),'normalMixture':float(terms[2].detach()),'quietRetention':float(retain.detach())};history.append(row);print(json.dumps(row),flush=True)
state={k:v.detach().cpu()for k,v in model.state_dict().items()};path=out/f'encoder-{a.steps}.pt';temporary=path.with_suffix('.pt.tmp')
with temporary.open('wb')as f:torch.save({'model_config':config.to_dict(),'model':state,'step':a.steps,'parent':str(parent_path),'production_candidate':False},f);f.flush();os.fsync(f.fileno())
temporary.replace(path);exported=TarnVeilSmartNet(config).eval();exported.load_state_dict(state);wrapper=SubframeExport(exported,None);eh,eq=exported.initial_state(1);onnx_path=out/f'encoder-{a.steps}.onnx';temp=out/f'encoder-{a.steps}.tmp.onnx'
torch.onnx.export(wrapper,(torch.randn(1,1,513,2),eh,eq,torch.randn(1,1,2,257,2)),str(temp),input_names=['spectrum','hidden','previous_log_magnitude','fine_spectrum'],output_names=['enhanced','hidden_out','log_magnitude_out','auxiliary_logits'],opset_version=18,dynamo=False)
onnx.checker.check_model(onnx.load(temp));temp.replace(onnx_path)
(out/'training-result.json').write_text(json.dumps({'selectionSha256':sha(out/'selection.json'),'history':history,'seconds':time.monotonic()-started,'onnxSha256':sha(onnx_path),'checkpointSha256':sha(path),'productionChanged':False},indent=2),encoding='utf-8');print(json.dumps({'exported':str(onnx_path),'sha256':sha(onnx_path)}),flush=True)
