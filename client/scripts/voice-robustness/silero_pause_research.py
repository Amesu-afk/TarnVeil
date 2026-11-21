"""Pinned generic VAD experiment, using saved public input and fixed NN output only.

The ONNX context/state protocol follows Silero's MIT-licensed OnnxWrapper.
The original license and exact upstream source are saved alongside the model.
"""
import argparse,hashlib,json,time
from pathlib import Path
import numpy as np
import onnxruntime as ort
import soundfile as sf

p=argparse.ArgumentParser();p.add_argument('mode',choices=['prepare','initial','full']);p.add_argument('--root',required=True);p.add_argument('--fixed-gain',type=float);a=p.parse_args()
repo=Path(__file__).resolve().parents[3];root=Path(a.root).resolve();load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();db=lambda x:float(20*np.log10(max(float(x),1e-20)));rms=lambda x:float(np.sqrt(np.mean(x*x)))
corpus=repo/'output/voice-quiet-click-repair-20261021/development/click'

def read(path):
 x,sr=sf.read(path,dtype='float64');assert sr==48000 and x.ndim==1 and np.isfinite(x).all();return x

if a.mode=='prepare':
 assert not(root/'plan.json').exists();sources=load(root/'source.json')
 for record in sources['files']:assert sha(root/record['file'])==record['sha256']
 plan={'vadModelSha256':sha(root/'silero_vad.onnx'),'upstream':sources,'corpus':str(corpus),'corpusSha256':sha(corpus/'cases.json'),'baseModel':'quiet-repair1600','baseModelSha256':'622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13','scriptSha256':sha(Path(__file__)),'parameters':{'frameSamples48k':1536,'frameSamples16k':512,'contextSamples16k':64,'speechThreshold':.1,'classifierTargetRms':.03,'classifierGainMax':128,'classifierPeakTarget':.5,'pauseGainDb':-18,'speechHoldSamples48k':15360,'outsideProtectionRampSamples48k':240,'decimation':'Take every third sample, matching the pinned official48k wrapper; no antialias FIR in this initial diagnostic.'},'variants':[{'name':'pre0','preRollSamples48k':0,'futureBoundSamples48k':1776},{'name':'pre32','preRollSamples48k':1536,'futureBoundSamples48k':3312}],'initialIds':['p268-mouse0-a18','clean-p233-a18'],'gates':{'hardPauseGainMinDb':6,'quietCleanWholeErrorRegressionMaxDb':.2,'quietCleanWorst100msErrorRegressionMaxDb':1},'boundary':'Offline development only, no personal input/training. Detector sees only raw microphone-equivalent audio, not clean targets or event labels. Audio path remains fixed repair1600 plus scalar pause attenuation. Classifier-only normalization never changes audio gain. Conservative future bounds37/69ms are required by this offline decision scheme; actual net added call latency is unmeasured. Two fixed pre-roll variants, no threshold sweep or release approval.'}
 if a.fixed_gain is not None:
  assert a.fixed_gain==8.;plan['parameters']['fixedClassifierGain']=a.fixed_gain;plan['parameters']['classifierInputClip']=1.;plan['boundary']+=' This fixed-gain variant replaces per-frame classifier AGC with a constant8 and classifier-only clipping at+-1; audio output is not normalized.'
 (root/'plan.json').write_text(json.dumps(plan,indent=2),encoding='utf-8');print(json.dumps({'variants':plan['variants'],'gates':plan['gates'],'classifierFixedGain':a.fixed_gain}));raise SystemExit

plan=load(root/'plan.json');assert sha(root/'silero_vad.onnx')==plan['vadModelSha256']and sha(corpus/'cases.json')==plan['corpusSha256'];assert sha(Path(__file__))==plan['scriptSha256'],'Do not alter frozen inference algorithm'
manifest=load(corpus/'cases.json');base_run=load(corpus/plan['baseModel']/'run.json');assert base_run['modelSha256']==plan['baseModelSha256'];expected={r['id']:r for r in base_run['rows']};options=ort.SessionOptions();options.intra_op_num_threads=1;options.inter_op_num_threads=1;session=ort.InferenceSession(str(root/'silero_vad.onnx'),options,providers=['CPUExecutionProvider']);parameters=plan['parameters'];frame=parameters['frameSamples48k'];timings=[]

def probabilities(wave):
 state=np.zeros((2,1,128),np.float32);context=np.zeros((1,64),np.float32);values=[];gains=[]
 for at in range(0,len(wave),frame):
  current=np.zeros(frame,np.float32);part=wave[at:at+frame];current[:len(part)]=part;current=current[::3];gain=parameters.get('fixedClassifierGain',max(1.,min(128.,.03/max(rms(current.astype('float64')),1e-12),.5/max(float(np.max(abs(current))),1e-12))));current=current*gain
  if 'fixedClassifierGain'in parameters:current=np.clip(current,-1,1)
  current=current[None];tensor=np.concatenate([context,current],axis=1);started=time.perf_counter();output,state=session.run(None,{'input':tensor,'state':state,'sr':np.array(16000,dtype=np.int64)});timings.append((time.perf_counter()-started)*1000);value=float(output[0,0]);assert np.isfinite(value)and 0<=value<=1;values.append(value);gains.append(gain);context=tensor[:,-64:].copy()
 return values,gains

def envelope(n,values,variant):
 keep=np.zeros(n,dtype=bool);pre=variant['preRollSamples48k'];hold=parameters['speechHoldSamples48k'];ramp=parameters['outsideProtectionRampSamples48k']
 for i,value in enumerate(values):
  if value>=parameters['speechThreshold']:keep[max(0,i*frame-pre):min(n,(i+1)*frame+hold)]=True
 gain=np.full(n,10**(parameters['pauseGainDb']/20),dtype='float64');gain[keep]=1.;edges=np.diff(np.r_[False,keep,False].astype(np.int8));starts=np.flatnonzero(edges==1);ends=np.flatnonzero(edges==-1)
 for start,end in zip(starts,ends):
  lo=max(0,start-ramp);hi=min(n,end+ramp)
  if start>lo:gain[lo:start]=np.maximum(gain[lo:start],np.linspace(10**(-18/20),1,start-lo,endpoint=False))
  if hi>end:gain[end:hi]=np.maximum(gain[end:hi],np.linspace(1,10**(-18/20),hi-end,endpoint=False))
 return gain

if a.mode=='full':
 initial=load(root/'initial-results.json');allowed={r['name']for r in initial['variants']if r['passesInitial']};assert allowed,'Initial screen rejected every variant'
else:allowed={v['name']for v in plan['variants']}
rows=[];variants=[];cache=root/'vad-cache';cache.mkdir(exist_ok=True)
for scene in manifest['cases']:
 if a.mode=='initial'and scene['id']not in plan['initialIds']:continue
 ident=scene['id'];raw_path=Path(scene['input']);base_path=corpus/plan['baseModel']/(ident+'.wav');record=expected[ident];assert sha(raw_path)==record['inputSha256']and sha(base_path)==record['sha256'];raw=read(raw_path);base=read(base_path);target=read(Path(scene['target']));cached=cache/(ident+'.json')
 if cached.exists():
  saved=load(cached);assert saved['rawSha256']==sha(raw_path)and saved['vadModelSha256']==plan['vadModelSha256'];values=saved['probabilities'];gains=saved['classifierGains']
 else:
  values,gains=probabilities(raw);saved={'rawSha256':sha(raw_path),'vadModelSha256':plan['vadModelSha256'],'probabilities':values,'classifierGains':gains};cached.write_text(json.dumps(saved,indent=2),encoding='utf-8')
 for variant in plan['variants']:
  if variant['name']not in allowed:continue
  gain=envelope(len(base),values,variant);out=base*gain;folder=root/variant['name'];folder.mkdir(exist_ok=True);path=folder/(ident+'.wav')
  if not path.exists():sf.write(path,out,48000,subtype='FLOAT')
  actual=read(path);assert np.max(abs(actual-out))<6e-8
  sl=slice(144000,336000);before=db(rms(base[sl]-target[sl]));after=db(rms(actual[sl]-target[sl]));local=[]
  for start in range(144000,336000,4800):
   section=slice(start,start+4800);local.append(db(rms(base[section]-target[section]))-db(rms(actual[section]-target[section])))
  pause=slice(48000,144000);rows.append({'id':ident,'kind':scene['kind'],'attenuationDb':scene['attenuationDb'],'variant':variant['name'],'outputSha256':sha(path),'rawSha256':sha(raw_path),'baseSha256':sha(base_path),'vadCacheSha256':sha(cached),'wholeWaveExact':bool(np.array_equal(actual,base)),'speechWaveExact':bool(np.array_equal(actual[sl],base[sl])),'speechErrorGainDb':before-after,'worst100msSpeechErrorGainDb':min(local),'pausePeakGainDb':db(np.max(abs(base[pause])))-db(np.max(abs(actual[pause]))),'classifierGainRange':[min(gains),max(gains)],'peakVadInPause':max(values[32:93]),'peakVadInSpeech':max(values[94:218])})
 for_variant=[r for r in rows if r['id']==ident];print(json.dumps({'id':ident,'variants':[{k:r[k]for k in ['variant','speechErrorGainDb','worst100msSpeechErrorGainDb','pausePeakGainDb','peakVadInPause','peakVadInSpeech']}for r in for_variant]}),flush=True)
for variant in plan['variants']:
 selected=[r for r in rows if r['variant']==variant['name']]
 if not selected:continue
 hard=next(r for r in selected if r['id']=='p268-mouse0-a18');clean=[r for r in selected if r['kind']=='control'and r['attenuationDb']==18];passed=hard['pausePeakGainDb']>=6 and min(r['speechErrorGainDb']for r in clean)>=-.2 and min(r['worst100msSpeechErrorGainDb']for r in clean)>=-1
 variants.append({'name':variant['name'],'passesInitial'if a.mode=='initial'else 'passesDevelopment':passed,'hardPauseGainDb':hard['pausePeakGainDb'],'worstQuietCleanErrorGainDb':min(r['speechErrorGainDb']for r in clean),'worstQuietClean100msErrorGainDb':min(r['worst100msSpeechErrorGainDb']for r in clean)})
result={'planSha256':sha(root/'plan.json'),'variants':variants,'rows':rows,'cpuInferenceMs':{'count':len(timings),'p50':float(np.median(timings))if timings else None,'p95':float(np.quantile(timings,.95))if timings else None},'boundary':plan['boundary']};(root/(a.mode+'-results.json')).write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps({'variants':variants,'inference':result['cpuInferenceMs']},indent=2))
