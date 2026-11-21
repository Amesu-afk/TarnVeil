"""Fixed generic speech-protection fusion; no targets in inference or personal training."""
import argparse,hashlib,json,shutil,sys,time
from pathlib import Path
import numpy as np
import onnxruntime as ort
import soundfile as sf
import torch

p=argparse.ArgumentParser();p.add_argument('mode',choices=['prepare','initial','full']);p.add_argument('--root',required=True);a=p.parse_args()
repo=Path(__file__).resolve().parents[3];root=Path(a.root).resolve();load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();db=lambda x:float(20*np.log10(max(float(x),1e-20)));rms=lambda x:float(np.sqrt(np.mean(x*x)));corpus=repo/'output/voice-quiet-click-repair-20261021/development/click';model_root=repo/'output/voice-quiet-click-repair-v2-20261021'

def read(path):
 x,sr=sf.read(path,dtype='float64');assert sr==48000 and x.ndim==1 and np.isfinite(x).all();return x

if a.mode=='prepare':
 assert not root.exists();root.mkdir();previous=root.parent/'voice-click-silero-fixed8-20261022'
 for name in ['silero_vad.onnx','LICENSE','official-utils_vad.py','source.json']:shutil.copyfile(previous/name,root/name)
 source=load(root/'source.json')
 for record in source['files']:assert sha(root/record['file'])==record['sha256']
 plan={'upstream':source,'vadModelSha256':sha(root/'silero_vad.onnx'),'baseModelSha256':sha(model_root/'encoder-1600.onnx'),'baseCheckpointSha256':sha(model_root/'encoder-1600.pt'),'corpusSha256':sha(corpus/'cases.json'),'scriptSha256':sha(Path(__file__)),'parameters':{'vadFrame48k':1536,'vadThreshold':.1,'classifierFixedGain':8,'classifierOnlyClip':1,'smartnetSpeechThreshold':.1,'smartnetConsecutiveFrames':2,'smartnetHop':480,'smartnetAnalysisLeftSupport':512,'smartnetAnalysisRightSupport':448,'speechHoldSamples48k':15360,'outsideRampSamples48k':240,'pauseGainDb':-18,'futureBoundSamples48k':1776},'initialIds':['p268-mouse0-a18','clean-p233-a18'],'gates':{'hardPauseGainMinDb':6,'quietCleanWholeErrorRegressionMaxDb':.2,'quietCleanWorst100msErrorRegressionMaxDb':1},'reuseVad':{'path':str(previous/'vad-cache'),'sourcePlanSha256':sha(previous/'plan.json'),'fixedClassifierGain':8},'boundary':'Public reused development only. Fixed repair1600 audio plus pause attenuation. Silero gets only raw audio with fixed classifier gain8, no audio gain normalization. Additional speech evidence is the existing same SmartNet auxiliary head, two consecutive10ms decisions, protecting their full analysis support. Target is used only by scorer. Worst future requirement37ms for offline envelope; actual browser scheduling/net added call latency unverified. No private voice, training, second denoiser audio, reserve, runtime/production changes or release approval.'}
 assert plan['baseModelSha256']=='622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13'
 (root/'plan.json').write_text(json.dumps(plan,indent=2),encoding='utf-8');shutil.copyfile(Path(__file__),root/'source-silero_fused_research.py');print(json.dumps({'futureBoundMs':37,'parameters':plan['parameters']}));raise SystemExit

plan=load(root/'plan.json');parameters=plan['parameters'];assert sha(Path(__file__))==plan['scriptSha256']and sha(root/'silero_vad.onnx')==plan['vadModelSha256']and sha(corpus/'cases.json')==plan['corpusSha256'];assert sha(model_root/'encoder-1600.pt')==plan['baseCheckpointSha256']and sha(model_root/'encoder-1600.onnx')==plan['baseModelSha256'];manifest=load(corpus/'cases.json');base_run=load(corpus/'quiet-repair1600/run.json');assert base_run['modelSha256']==plan['baseModelSha256'];records={r['id']:r for r in base_run['rows']};cache=root/'cache';cache.mkdir(exist_ok=True)
opts=ort.SessionOptions();opts.intra_op_num_threads=1;opts.inter_op_num_threads=1;vad=ort.InferenceSession(str(root/'silero_vad.onnx'),opts,providers=['CPUExecutionProvider']);nn_ort=ort.InferenceSession(str(model_root/'encoder-1600.onnx'),opts,providers=['CPUExecutionProvider'])if a.mode=='initial'else None
torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False;sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');from smartnet.model import SmartNetConfig,TarnVeilSmartNet
checkpoint=torch.load(model_root/'encoder-1600.pt',map_location='cpu',weights_only=True);model=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).eval().cuda();model.load_state_dict(checkpoint['model']);cpu_times=[]

def silero_probabilities(wave):
 state=np.zeros((2,1,128),np.float32);context=np.zeros((1,64),np.float32);values=[]
 for at in range(0,len(wave),1536):
  current=np.zeros(1536,np.float32);part=wave[at:at+1536];current[:len(part)]=part;current=np.clip(current[::3]*8,-1,1)[None];tensor=np.concatenate([context,current],1);start=time.perf_counter();output,state=vad.run(None,{'input':tensor,'state':state,'sr':np.array(16000,dtype=np.int64)});cpu_times.append((time.perf_counter()-start)*1000);values.append(float(output[0,0]));context=tensor[:,-64:].copy()
 return values

def smartnet_probabilities(wave,validate):
 x=torch.from_numpy(wave.astype('float32'))[None].cuda();long=torch.view_as_real(torch.stft(torch.nn.functional.pad(x,(544,0)),1024,480,960,torch.hann_window(960,device='cuda'),center=False,return_complex=True).transpose(1,2));fine=torch.view_as_real(torch.stft(torch.nn.functional.pad(x,(304,0)),512,240,480,torch.hann_window(480,device='cuda'),center=False,return_complex=True).transpose(1,2)).reshape(1,-1,2,257,2)
 with torch.no_grad():
  h,q=model.initial_state(1,'cuda');aux=model(long,h,q,fine_spectrum=fine)[3][0,:,0];values=torch.sigmoid(aux).cpu().numpy()
 maximum=None
 if validate:
  l=long.cpu().numpy();f=fine.cpu().numpy();h=np.zeros((1,1,model.config.hidden_size),np.float32);q=np.zeros((1,513),np.float32);other=[]
  for i in range(l.shape[1]):
   h,q,auxiliary=nn_ort.run(['hidden_out','log_magnitude_out','auxiliary_logits'],{'spectrum':l[:,i:i+1],'fine_spectrum':f[:,i:i+1],'hidden':h,'previous_log_magnitude':q});other.append(float(1/(1+np.exp(-auxiliary[0,0,0]))))
  maximum=float(np.max(abs(values-np.array(other))));assert maximum<1e-4,maximum
 assert np.isfinite(values).all()and values.min()>=0 and values.max()<=1
 return values.tolist(),maximum

def gain_envelope(n,silero,smartnet):
 keep=np.zeros(n,dtype=bool);hold=15360;ramp=240
 for i,probability in enumerate(silero):
  if probability>=.1:keep[i*1536:min(n,(i+1)*1536+hold)]=True
 for i in range(1,len(smartnet)):
  if smartnet[i-1]>=.1 and smartnet[i]>=.1:keep[max(0,(i-1)*480-512):min(n,i*480+448+hold)]=True
 floor=10**(-18/20);gain=np.full(n,floor);gain[keep]=1.;edges=np.diff(np.r_[False,keep,False].astype(np.int8))
 for start,end in zip(np.flatnonzero(edges==1),np.flatnonzero(edges==-1)):
  lo=max(0,start-ramp);hi=min(n,end+ramp)
  if start>lo:gain[lo:start]=np.maximum(gain[lo:start],np.linspace(floor,1,start-lo,endpoint=False))
  if hi>end:gain[end:hi]=np.maximum(gain[end:hi],np.linspace(1,floor,hi-end,endpoint=False))
 return gain

if a.mode=='full':assert load(root/'initial-results.json')['passesInitial']
rows=[];folder=root/'output';folder.mkdir(exist_ok=True)
for scene in manifest['cases']:
 ident=scene['id']
 if a.mode=='initial'and ident not in plan['initialIds']:continue
 raw_path=Path(scene['input']);base_path=corpus/'quiet-repair1600'/(ident+'.wav');record=records[ident];assert sha(raw_path)==record['inputSha256']and sha(base_path)==record['sha256'];raw=read(raw_path);base=read(base_path);target=read(Path(scene['target']));cached=cache/(ident+'.json')
 if cached.exists():
  saved=load(cached);assert saved['rawSha256']==sha(raw_path)and saved['baseCheckpointSha256']==plan['baseCheckpointSha256'];silero=saved['silero'];smartnet=saved['smartnet'];maximum=saved['nativeVsOnnxSpeechMax']
 else:
  reused=Path(plan['reuseVad']['path'])/(ident+'.json')
  if reused.exists():
   source=load(reused);assert source['rawSha256']==sha(raw_path)and source['vadModelSha256']==plan['vadModelSha256']and all(g==8 for g in source['classifierGains']);silero=source['probabilities']
  else:silero=silero_probabilities(raw)
  smartnet,maximum=smartnet_probabilities(raw,a.mode=='initial');saved={'rawSha256':sha(raw_path),'baseCheckpointSha256':plan['baseCheckpointSha256'],'silero':silero,'smartnet':smartnet,'nativeVsOnnxSpeechMax':maximum};cached.write_text(json.dumps(saved,indent=2),encoding='utf-8')
 gain=gain_envelope(len(base),silero,smartnet);out=base*gain;path=folder/(ident+'.wav')
 if not path.exists():sf.write(path,out,48000,subtype='FLOAT')
 actual=read(path);assert np.max(abs(actual-out))<6e-8;sl=slice(144000,336000);error_gain=db(rms(base[sl]-target[sl]))-db(rms(actual[sl]-target[sl]));local=[]
 for start in range(144000,336000,4800):
  section=slice(start,start+4800);local.append(db(rms(base[section]-target[section]))-db(rms(actual[section]-target[section])))
 pauses=[]
 for start,end in [(1,3),(7.2,9)]:
  section=slice(round(start*48000),round(end*48000));assert np.max(abs(target[section]))==0;pauses.append({'start':start,'end':end,'peakGainDb':db(np.max(abs(base[section])))-db(np.max(abs(actual[section])))})
 row={'id':ident,'kind':scene['kind'],'attenuationDb':scene['attenuationDb'],'outputSha256':sha(path),'rawSha256':sha(raw_path),'baseSha256':sha(base_path),'cacheSha256':sha(cached),'wholeWaveExact':bool(np.array_equal(base,actual)),'speechWaveExact':bool(np.array_equal(base[sl],actual[sl])),'speechErrorGainDb':error_gain,'worst100msSpeechErrorGainDb':min(local),'pauses':pauses,'nativeVsOnnxSpeechMax':maximum};rows.append(row);print(json.dumps({k:row[k]for k in ['id','wholeWaveExact','speechWaveExact','speechErrorGainDb','worst100msSpeechErrorGainDb','pauses','nativeVsOnnxSpeechMax']}),flush=True)
hard=next(r for r in rows if r['id']=='p268-mouse0-a18');clean=[r for r in rows if r['kind']=='control'and r['attenuationDb']==18];passed=hard['pauses'][0]['peakGainDb']>=6 and min(r['speechErrorGainDb']for r in clean)>=-.2 and min(r['worst100msSpeechErrorGainDb']for r in clean)>=-1
result={'passesInitial'if a.mode=='initial'else 'passesDevelopment':passed,'planSha256':sha(root/'plan.json'),'rows':rows,'summary':{'hardPauseGainDb':hard['pauses'][0]['peakGainDb'],'worstQuietCleanErrorGainDb':min(r['speechErrorGainDb']for r in clean),'worstQuietClean100msErrorGainDb':min(r['worst100msSpeechErrorGainDb']for r in clean),'allCleanWholeWaveExact':all(r['wholeWaveExact']for r in rows if r['kind']=='control'),'allSpeechWindowsExact':all(r['speechWaveExact']for r in rows)},'boundary':plan['boundary']};(root/(a.mode+'-results.json')).write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps({'passes':passed,**result['summary']},indent=2))
