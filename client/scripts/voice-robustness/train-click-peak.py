"""Fixed fine-tunes; optional research features stay inside one exported model."""
import argparse,hashlib,json,os,shutil,subprocess,sys,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import onnx
from click_peak_loss import fine_synthesize,residual_peak_loss
p=argparse.ArgumentParser();p.add_argument('--output',default='output/voice-click-peak-20261021');p.add_argument('--steps',type=int,default=800);p.add_argument('--curated-extension',action='store_true');p.add_argument('--train-context',action='store_true');p.add_argument('--foreground-loss',action='store_true');p.add_argument('--train-attenuation-head',action='store_true');p.add_argument('--logit-loss',action='store_true');p.add_argument('--fine-phase',action='store_true');p.add_argument('--seed',type=int,default=2026102127);p.add_argument('--warm-start');a=p.parse_args();assert 1<=a.steps<=4000
repo=Path(__file__).resolve().parents[3];scripts=Path(__file__).parent;project=Path('E:/TarnVeil_GTCRN_Training/smartnet');root=(repo/a.output).resolve();source=repo/'output/voice-quiet-click-model-v2-20261021';warm_root=repo/'output/voice-quiet-click-repair-v2-20261021'
sha=lambda p:hashlib.sha256(Path(p).read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
assert not root.exists();assert root.parent.exists();assert shutil.disk_usage(root.parent).free>400*1024**2;root.mkdir()
torch.set_num_threads(2);torch.manual_seed(a.seed);rng=np.random.default_rng(a.seed);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
assert not a.logit_loss or (a.foreground_loss and a.train_attenuation_head)
assert torch.cuda.is_available()
# Verify the NEW loss synthesis against the actual existing JavaScript DSP first.
x=rng.normal(0,.01,3840).astype('float32');sf.write(root/'grid.wav',x,48000,subtype='FLOAT');subprocess.run(['node','--experimental-transform-types','--no-warnings',str(scripts/'probe-click-peak-grid.mjs'),str(root/'grid.wav'),str(root/'grid-js')],cwd=repo,check=True,capture_output=True)
masked=np.fromfile(root/'grid-js/masked.f32',dtype='float32').reshape(1,-1,257,2);gold=np.fromfile(root/'grid-js/output.f32',dtype='float32');tensor=torch.from_numpy(masked).requires_grad_();actual=fine_synthesize(tensor);d=actual.detach().numpy().reshape(-1)[304:]-gold[304:];maximum=float(np.max(abs(d)));relative=float(np.linalg.norm(d)/np.linalg.norm(gold[304:]));assert maximum<1e-6 and relative<1e-6
loss=residual_peak_loss(tensor,torch.from_numpy(np.pad(x,(0,len(gold)-len(x))))[None]);loss.backward();assert torch.isfinite(tensor.grad).all()and tensor.grad.abs().max()>0
(root/'loss-grid-check.json').write_text(json.dumps({'maxDifference':maximum,'relativeRmsDifference':relative,'gradientFiniteNonzero':True,'pythonHelperSha256':sha(scripts/'click_peak_loss.py'),'jsProbeSha256':sha(scripts/'probe-click-peak-grid.mjs'),'scope':'Differentiable waveform loss agrees with existing fine-grid JavaScript overlap-add, aligned304. Synthesis used for training loss only, absent from exported NN.'},indent=2),encoding='utf-8')
sys.path.insert(0,str(project));from smartnet.model import SmartNetConfig,TarnVeilSmartNet
from smartnet.export_onnx import SubframeExport
parent_path=project/'runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt';parent=torch.load(parent_path,map_location='cpu',weights_only=True);warm=warm_root/'encoder-1600.pt';checkpoint=torch.load(warm,map_location='cpu',weights_only=True);assert sha(warm_root/'encoder-1600.onnx')=='622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13';config=SmartNetConfig(**checkpoint['model_config']);assert checkpoint['model_config']==parent['model_config']
start=torch.load(Path(a.warm_start).resolve(),map_location='cpu',weights_only=True)if a.warm_start else checkpoint;assert start['model_config']==checkpoint['model_config']
model=TarnVeilSmartNet(config).eval();model.load_state_dict(start['model']);teacher=TarnVeilSmartNet(config).eval();teacher.load_state_dict(checkpoint['model']);trainable=[]
phase_check=None
if a.fine_phase:
 from fine_phase_model import create_fine_phase,check_zero_projection_identity
 model=create_fine_phase(config,start['model'],allow_initial_projection=True).eval();phase_check=check_zero_projection_identity(model,teacher);shutil.copyfile(scripts/'fine_phase_model.py',root/'fine_phase_model.py')
for name,param in model.named_parameters():
 param.requires_grad_(name.startswith('encoder')or(a.train_context and name.startswith(('to_recurrent.','recurrent.','from_recurrent.','band_in.','band_out.')))or(a.train_attenuation_head and name.startswith('mask_head.')))
 if param.requires_grad:trainable.append(name)
sources=load(source/'training-sources.json');reserve=load(warm_root/'selection.json')
if a.curated_extension:
 from extend_click_coverage import extend_sources
 sources=extend_sources(repo,sources,reserve);shutil.copyfile(scripts/'extend_click_coverage.py',root/'extend_click_coverage.py')
assert not {r['speaker']for r in sources['speech']}&set(reserve['freshSpeakers']);assert not{r['sha256']for r in sources['noise']}&{r['sha256']for r in reserve['freshNoiseHashes']}
for name in ['train-click-peak.py','click_peak_loss.py','probe-click-peak-grid.mjs']:shutil.copyfile(scripts/name,root/name)
(root/'training-sources.json').write_text(json.dumps(sources,indent=2),encoding='utf-8')
selection={'seed':2026102127,'steps':800,'snapshots':[800],'learningRate':1e-6,'contextSeconds':1.6,'parentSha256':sha(parent_path),'warmStartSha256':sha(warm),'teacherOnnxSha256':sha(warm_root/'encoder-1600.onnx'),'trainingScriptSha256':sha(__file__),'trainingSourcesSha256':sha(root/'training-sources.json'),'lossHelperSha256':sha(scripts/'click_peak_loss.py'),'trainableNames':trainable,'architectureChanged':False,'runtimeModels':1,'runtimeInputGain':False,'extraLookaheadSamples':0,'lossWeights':{'cleanTeacher':256,'mixtureTeacher':256,'noiseSpectral':8,'noiseWaveformPeak':4},'freshSpeakers':reserve['freshSpeakers'],'freshNoiseNames':reserve['freshNoiseNames'],'freshNoiseHashes':reserve['freshNoiseHashes'],'augmentation':'Recorded noise only, random0.6-1.6 speed interpolation, random0-0.8s zero prefix for every branch. Speech not time-stretched. Source-disjoint from known development and reserved identities.','developmentPlan':'Known38 development cases. Previous gates remain failed, human speech retention applies only to repair1600 clips. One fixed final800 snapshot, no checkpoint selection. Check all pause sample windows, including source boundaries/tails omitted by prior event selection; preserve quiet speech against repair1600.','freshBoundary':'Reserve stays unused; no model promotion on this known development. Original v54/older research exposure unknown.'}
selection.update({'steps':a.steps,'snapshots':[a.steps],'warmStartSha256':sha(Path(a.warm_start).resolve())if a.warm_start else sha(warm),'contextLayersTrainable':a.train_context,'contextLearningRate':3e-7 if a.train_context else None,'coverageExtension':sources.get('coverageExtension'),'sampling':'Quiet-noise branch50percent recorded train trackpad when available, remainder extended mouse; normal/mixed branch25percent trackpad, remainder full noise pool.'if a.curated_extension else selection['augmentation']})
selection.update({'foregroundAwareLoss':a.foreground_loss,'trainAttenuationHead':a.train_attenuation_head,'attenuationHeadLearningRate':1e-4 if a.train_attenuation_head else None,'trainableMaskRows':[0,3]if a.train_attenuation_head else [],'foregroundLossBoundary':'Clean-target spectra are available only in training. Mixed teacher preservation weighted toward foreground, with clean-target noise supervision and positive foreground-error-regression penalty. Inference receives microphone spectra only.'if a.foreground_loss else None})
if a.foreground_loss:selection['lossWeights']={'cleanTeacher':256,'mixtureVoiceTeacher':128,'foregroundErrorRegression':128,'noiseSpectral':8,'noiseWaveformPeak':4,'mixtureNoiseToClean':8,'mixtureWaveformErrorPeak':4}
selection['seed']=a.seed
if a.fine_phase:selection.update({'architectureChanged':True,'featureVariant':'fine-phase-v1','featureVariantHelperSha256':sha(scripts/'fine_phase_model.py'),'zeroProjectionIdentity':phase_check,'phaseProjectionLearningRate':1e-4,'newParameterCount':int(model.encoder1.phase_projection.weight.numel()),'featureVariantBoundary':'Existing four ONNX inputs and same state/grid; add bounded real/imag fine-spectrum phase features and one zero-initialized convolution into encoder1. No new waveform gain, FFT, lookahead, second model or runtime gate. Actual browser cost not yet measured.'})
if a.logit_loss:
 from click_logit_loss import attenuation_logits,logit_terms,check_gradients
 shutil.copyfile(scripts/'click_logit_loss.py',root/'click_logit_loss.py');selection.update({'logitLoss':True,'logitLossHelperSha256':sha(scripts/'click_logit_loss.py'),'logitGradientCheck':check_gradients(),'logitLossWeights':{'cleanTeacherRawLogitMse':2,'mixtureVoiceTeacherRawLogitMse':2,'noiseZeroGainBce':8,'mixtureNoiseZeroGainBce':2},'logitLossBoundary':'Original attenuation is sigmoid(6-raw_logit). Supervise zero noise gain before saturation; clean/foreground teacher raw-logit preservation stays active. Training only, no new inference operation.'})
(root/'selection.json').write_text(json.dumps(selection,indent=2),encoding='utf-8')
def read(row):
 path=Path(row['path']);assert sha(path)==row['sha256'];x,sr=sf.read(path,dtype='float32',always_2d=True);assert sr==48000 and np.isfinite(x).all();return x.mean(1)
speech=[read(r)for r in sources['speech']];noises=[read(r)[:480000]for r in sources['noise']];length=76800;trackpads=[i for i,r in enumerate(sources['noise'])if r['kind']=='real_trackpad'];curated_mouse=[i for i,r in enumerate(sources['noise'])if r.get('domain')=='curated-mouse'and r['kind']=='real_mouse']
def noise_index(branch):
 if trackpads and rng.random()<(.5 if branch==1 else .25):return int(rng.choice(trackpads))
 if branch==1 and curated_mouse:return int(rng.choice(curated_mouse))
 return int(rng.integers(len(noises)))
def excerpt(wave,n,event=False):
 if event:
  hits=np.flatnonzero(abs(wave)>.2*np.max(abs(wave)));center=int(rng.choice(hits));start=int(np.clip(center-int(rng.integers(max(1,n//5),max(2,4*n//5))),0,max(0,len(wave)-n)))
 else:start=int(rng.integers(0,max(1,len(wave)-n+1)))
 x=wave[start:start+n].copy();return np.pad(x,(0,max(0,n-len(x))))
def batch():
 clips=[];targets=[]
 for i in range(4):
  lead=int(rng.choice([0,7200,19200,38400]));n=length-lead;s=excerpt(speech[int(rng.integers(len(speech)))],n);s*=.2/max(float(np.max(abs(s))),1e-6);speed=float(rng.uniform(.6,1.6));raw=excerpt(noises[noise_index(i)],int(np.ceil(n*speed))+1,True);noise=np.interp(np.arange(n)*speed,np.arange(len(raw)),raw).astype('float32');noise*=float(rng.uniform(.012,.1))/max(float(np.max(abs(noise))),1e-6)
  if i==0:noise.fill(0)
  if i in [1,2]:s.fill(0)
  quiet=i in [0,1]or(i==3 and rng.random()<.5)
  if a.foreground_loss and i==0:quiet=rng.random()<.8
  level=float(rng.choice([-18,-24,-30,-36]))if quiet else float(rng.choice([-6,0,6]));clips.append(np.pad((s+noise)*10**(level/20),(lead,0)));targets.append(np.pad(s*10**(level/20),(lead,0)))
 x=torch.tensor(np.array(clips),device='cuda');return(x,torch.tensor(np.array(targets),device='cuda'))if a.foreground_loss else x
model=model.cuda().train();teacher=teacher.cuda().eval()
for param in teacher.parameters():param.requires_grad_(False)
head_cache={}
if a.logit_loss:
 model.mask_head.register_forward_hook(lambda m,args,out:head_cache.__setitem__('student',out))
 teacher.mask_head.register_forward_hook(lambda m,args,out:head_cache.__setitem__('teacher',out.detach()))
if a.train_attenuation_head:
 def attenuation_rows_only(gradient):
  value=gradient.clone();value[[1,2,4,5]]=0;return value
 model.mask_head.weight.register_hook(attenuation_rows_only);model.mask_head.bias.register_hook(attenuation_rows_only)
window=torch.hann_window(960,device='cuda');fine_window=torch.hann_window(480,device='cuda');groups=[{'params':[p for n,p in model.named_parameters()if p.requires_grad and n.startswith('encoder')and '.phase_projection.'not in n],'lr':selection['learningRate']}]
if a.fine_phase:groups.append({'params':list(model.encoder1.phase_projection.parameters()),'lr':1e-4})
if a.train_context:groups.append({'params':[p for n,p in model.named_parameters()if p.requires_grad and not n.startswith(('encoder','mask_head.'))],'lr':3e-7})
if a.train_attenuation_head:groups.append({'params':list(model.mask_head.parameters()),'lr':1e-4})
optimizer=torch.optim.AdamW(groups,weight_decay=0)
def grids(x):
 long=torch.view_as_real(torch.stft(torch.nn.functional.pad(x,(544,0)),1024,480,960,window,center=False,return_complex=True).transpose(1,2));fine=torch.view_as_real(torch.stft(torch.nn.functional.pad(x,(304,0)),512,240,480,fine_window,center=False,return_complex=True).transpose(1,2));return long,fine.reshape(len(x),-1,2,257,2),fine
def anchor(y,ref,raw):
 error=(y-ref).square().sum(-1).mean(-1);scale=(ref.square().sum(-1).mean(-1)+raw.square().sum(-1).mean(-1)*.0001).clamp_min(1e-12);v=torch.log1p(error/scale);return v.mean()+.5*v.topk(max(1,v.shape[-1]//10),dim=-1).values.mean()
started=time.monotonic();history=[];print(json.dumps({'gridMaxDifference':maximum,'steps':a.steps,'sourcesSpeech':len(speech),'sourcesNoise':len(noises),'selectionSha256':sha(root/'selection.json')}),flush=True)
for step in range(1,a.steps+1):
 data=batch();x,clean_wave=data if a.foreground_loss else(data,None);long,fine,raw=grids(x);h,q=model.initial_state(4,'cuda');y=model(long,h,q,fine_spectrum=fine)[0]
 with torch.no_grad():ref=teacher(long,h,q,fine_spectrum=fine)[0]
 clean=anchor(y[0],ref[0],raw[0]);mixed=anchor(y[3],ref[3],raw[3]);noise_y=y[1:3];noise_raw=raw[1:3];energy=noise_raw.square().sum(-1).mean(-1);scale=(energy+energy.mean(-1,keepdim=True)*.0001).clamp_min(1e-12);values=noise_y.square().sum(-1).mean(-1)/scale;spec=values.mean()+values.topk(max(1,values.shape[-1]//10),dim=-1).values.mean();peak=residual_peak_loss(noise_y,x[1:3]);loss=256*clean+256*mixed+8*spec+4*peak
 if a.foreground_loss:
  with torch.no_grad():_,_,truth=grids(clean_wave)
  voice=truth[3].square().sum(-1);noise=(raw[3]-truth[3]).square().sum(-1);fraction=voice/(voice+noise+1e-16);weight=fraction.sqrt();denom=(voice.mean(-1)+raw[3].square().sum(-1).mean(-1)*.001).clamp_min(1e-12);new_error=(y[3]-truth[3]).square().sum(-1);old_error=(ref[3]-truth[3]).square().sum(-1)
  mixed=torch.log1p(((y[3]-ref[3]).square().sum(-1)*weight).mean(-1)/denom).mean();regression=(((new_error-old_error).clamp_min(0)*weight).mean(-1)/denom).mean();mixed_noise=((new_error*(1-fraction)).mean(-1)/denom).mean();mixed_peak=residual_peak_loss(y[3:4]-truth[3:4],x[3:4]-clean_wave[3:4]);loss=256*clean+128*mixed+128*regression+8*spec+4*peak+8*mixed_noise+4*mixed_peak
 if a.logit_loss:
  student_logits=attenuation_logits(head_cache['student'],4,long.shape[1]);teacher_logits=attenuation_logits(head_cache['teacher'],4,long.shape[1]);logit_clean,logit_voice,logit_noise,logit_mixed_noise=logit_terms(student_logits,teacher_logits,raw,truth);loss=loss+2*logit_clean+2*logit_voice+8*logit_noise+2*logit_mixed_noise
 assert torch.isfinite(loss);optimizer.zero_grad(set_to_none=True);loss.backward();torch.nn.utils.clip_grad_norm_([p for p in model.parameters()if p.requires_grad],.3);optimizer.step()
 if step%50==0:
  row={'step':step,'seconds':time.monotonic()-started,'loss':float(loss.detach()),'cleanTeacher':float(clean.detach()),'mixtureTeacher':float(mixed.detach()),'noiseSpectral':float(spec.detach()),'noiseWaveformPeak':float(peak.detach())}
  if a.logit_loss:row['logitLoss']={k:float(v.detach())for k,v in [('clean',logit_clean),('voice',logit_voice),('noise',logit_noise),('mixtureNoise',logit_mixed_noise)]}
  history.append(row);print(json.dumps(row),flush=True)
state={k:v.detach().cpu()for k,v in model.state_dict().items()}
if a.train_attenuation_head:
 for key in ['mask_head.weight','mask_head.bias']:assert torch.equal(state[key][[1,2,4,5]],start['model'][key][[1,2,4,5]])
path=root/f'encoder-{a.steps}.pt';temporary=path.with_suffix('.pt.tmp')
with temporary.open('wb')as f:torch.save({'model_config':config.to_dict(),'model':state,'step':a.steps,'parent':str(parent_path),'production_candidate':False,'feature_variant':'fine-phase-v1'if a.fine_phase else None},f);f.flush();os.fsync(f.fileno())
temporary.replace(path);exported=create_fine_phase(config,state).eval()if a.fine_phase else TarnVeilSmartNet(config).eval();exported.load_state_dict(state);wrapper=SubframeExport(exported,None);h,q=exported.initial_state(1);temp=root/f'encoder-{a.steps}.tmp.onnx';onnx_path=root/f'encoder-{a.steps}.onnx';torch.onnx.export(wrapper,(torch.randn(1,1,513,2),h,q,torch.randn(1,1,2,257,2)),str(temp),input_names=['spectrum','hidden','previous_log_magnitude','fine_spectrum'],output_names=['enhanced','hidden_out','log_magnitude_out','auxiliary_logits'],opset_version=18,dynamo=False);onnx.checker.check_model(onnx.load(temp));temp.replace(onnx_path)
(root/'training-result.json').write_text(json.dumps({'selectionSha256':sha(root/'selection.json'),'history':history,'seconds':time.monotonic()-started,'onnxSha256':sha(onnx_path),'checkpointSha256':sha(path),'productionChanged':False},indent=2),encoding='utf-8');print(json.dumps({'exported':str(onnx_path),'sha256':sha(onnx_path)}),flush=True)
