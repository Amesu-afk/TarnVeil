"""Broaden characterization after listening while retaining the failed numerical gate.

Inference functions are loaded from the exact frozen research source; no changed
thresholds or new training. This is not a bypass into the application's runtime.
"""
import argparse,ast,hashlib,json,shutil,sys,time
from pathlib import Path
import numpy as np
import onnxruntime as ort
import soundfile as sf
import torch

p=argparse.ArgumentParser();p.add_argument('mode',choices=['coverage','prepare-phase','phase']);p.add_argument('--root',required=True);a=p.parse_args();repo=Path(__file__).resolve().parents[3];root=Path(a.root).resolve();load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();db=lambda x:float(20*np.log10(max(float(x),1e-20)));rms=lambda x:float(np.sqrt(np.mean(x*x)));plan=load(root/'plan.json');frozen=root/'source-silero_fused_research.py';assert sha(frozen)==plan['scriptSha256'];corpus=repo/'output/voice-quiet-click-repair-20261021/development/click';assert sha(corpus/'cases.json')==plan['corpusSha256'];original_manifest=load(corpus/'cases.json');base_model=repo/'output/voice-quiet-click-repair-v2-20261021';assert sha(base_model/'encoder-1600.onnx')==plan['baseModelSha256'];phase=root/'phase'

def read(path):
 x,sr=sf.read(path,dtype='float64');assert sr==48000 and x.ndim==1 and np.isfinite(x).all();return x

if a.mode=='prepare-phase':
 assert not phase.exists();phase.mkdir();cases=[]
 for ident in ['p268-mouse0-a18','clean-p233-a18']:
  scene=next(c for c in original_manifest['cases']if c['id']==ident);raw=read(Path(scene['input']));target=read(Path(scene['target']))
  for shift in [0,1,120,240,360]:
   n=((len(raw)+shift+479)//480)*480;case={**scene,'id':ident+'-shift'+str(shift),'originalId':ident,'shift':shift,'originalSamples':len(raw)}
   for key,wave in [('input',raw),('target',target)]:
    x=np.zeros(n);x[shift:shift+len(wave)]=wave;path=phase/(case['id']+'-'+key+'.wav');sf.write(path,x,48000,subtype='FLOAT');case[key]=str(path)
   cases.append(case)
 (phase/'cases.json').write_text(json.dumps({'rate':48000,'cases':cases,'boundary':'Predeclared5 sample shifts of2 known public development scenes, same fixed repair1600. Target for scoring only.'},indent=2),encoding='utf-8');(phase/'protocol.json').write_text(json.dumps({'scriptSha256':sha(Path(__file__)),'frozenInferenceSha256':sha(frozen),'planSha256':sha(root/'plan.json'),'phases':[0,1,120,240,360],'hardExtraPeakGainMinDb':6,'quietCleanWholeErrorRegressionMaxDb':.2,'original100msGateRetained':1},indent=2),encoding='utf-8');print(json.dumps({'phaseCases':len(cases),'corpus':str(phase)}));raise SystemExit

feedback_path=root/'human-feedback.json';feedback=load(feedback_path);assert feedback['userText']=='Клики тише, речь сохранилась';assert feedback['manifestSha256']==sha(root/'listening/manifest.json')
protocol_path=root/(a.mode+'-audit-protocol.json');assert not(root/(a.mode+'-audit-results.json')).exists(),'Never overwrite a completed audit'
if protocol_path.exists():shutil.copyfile(protocol_path,root/(a.mode+'-audit-protocol-attempt-'+str(time.time_ns())+'.json'))
protocol={'scriptSha256':sha(Path(__file__)),'frozenInferenceSha256':sha(frozen),'humanFeedbackSha256':sha(feedback_path),'initialResultsSha256':sha(root/'initial-results.json'),'initialNumericalGateStillFailed':not load(root/'initial-results.json')['passesInitial'],'scope':'Additional characterization after user retained-speech feedback on named examples, not a changed/relaxed numerical gate or release approval.'};protocol_path.write_text(json.dumps(protocol,indent=2),encoding='utf-8')
opts=ort.SessionOptions();opts.intra_op_num_threads=1;opts.inter_op_num_threads=1;vad=ort.InferenceSession(str(root/'silero_vad.onnx'),opts,providers=['CPUExecutionProvider']);torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False;sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');from smartnet.model import SmartNetConfig,TarnVeilSmartNet
checkpoint=torch.load(base_model/'encoder-1600.pt',map_location='cpu',weights_only=True);assert sha(base_model/'encoder-1600.pt')==plan['baseCheckpointSha256'];model=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).eval().cuda();model.load_state_dict(checkpoint['model']);namespace={'np':np,'torch':torch,'time':time,'rms':rms,'model':model,'vad':vad,'nn_ort':None,'cpu_times':[]};tree=ast.parse(frozen.read_text(encoding='utf-8'));functions=[node for node in tree.body if isinstance(node,ast.FunctionDef)and node.name in ['silero_probabilities','smartnet_probabilities','gain_envelope']];assert len(functions)==3;exec(compile(ast.Module(body=functions,type_ignores=[]),str(frozen),'exec'),namespace)
active_corpus=corpus if a.mode=='coverage'else phase;manifest=original_manifest if a.mode=='coverage'else load(phase/'cases.json');base_run=load(active_corpus/'quiet-repair1600/run.json');assert base_run['modelSha256']==plan['baseModelSha256']and base_run['corpusSha256']==sha(active_corpus/'cases.json');expected={r['id']:r for r in base_run['rows']};cache=root/'cache'if a.mode=='coverage'else phase/'cache';cache.mkdir(exist_ok=True);folder=root/'coverage-output'if a.mode=='coverage'else phase/'fused-output';folder.mkdir(exist_ok=True);rows=[]
for scene in manifest['cases']:
 ident=scene['id'];raw_path=Path(scene['input']);base_path=active_corpus/'quiet-repair1600'/(ident+'.wav');record=expected[ident];assert sha(raw_path)==record['inputSha256']and sha(base_path)==record['sha256'];raw=read(raw_path);base=read(base_path);target=read(Path(scene['target']));cached=cache/(ident+'.json')
 if cached.exists():
  saved=load(cached);assert saved['rawSha256']==sha(raw_path)and saved['baseCheckpointSha256']==plan['baseCheckpointSha256']
 else:
  values=namespace['silero_probabilities'](raw);nn_values,_=namespace['smartnet_probabilities'](raw,False);saved={'rawSha256':sha(raw_path),'baseCheckpointSha256':plan['baseCheckpointSha256'],'silero':values,'smartnet':nn_values,'nativeVsOnnxSpeechMax':None};cached.write_text(json.dumps(saved,indent=2),encoding='utf-8')
 gain=namespace['gain_envelope'](len(base),saved['silero'],saved['smartnet']);output=base*gain;path=folder/(ident+'.wav')
 if not path.exists():sf.write(path,output,48000,subtype='FLOAT')
 actual=read(path);assert np.array_equal(actual,output.astype('float32').astype('float64'));shift=scene.get('shift',0);sl=slice(144000+shift,336000+shift);error_gain=db(rms(base[sl]-target[sl]))-db(rms(actual[sl]-target[sl]));local=[]
 for start in range(144000+shift,336000+shift,4800):
  section=slice(start,start+4800);before=db(rms(base[section]-target[section]));after=db(rms(actual[section]-target[section]));local.append({'start':(start-shift)/48000,'errorGainDb':before-after,'targetRmsDbfs':db(rms(target[section])),'targetPeakDbfs':db(float(np.max(abs(target[section])))),'differencePeakDbfs':db(float(np.max(abs(base[section]-actual[section]))))})
 pause=slice(48000+shift,144000+shift);row={'id':ident,'originalId':scene.get('originalId',ident),'shift':shift,'kind':scene['kind'],'attenuationDb':scene['attenuationDb'],'rawSha256':sha(raw_path),'baseSha256':sha(base_path),'outputSha256':sha(path),'cacheSha256':sha(cached),'speechWaveExact':bool(np.array_equal(base[sl],actual[sl])),'wholeWaveExact':bool(np.array_equal(base,actual)),'speechErrorGainDb':error_gain,'worst100ms':min(local,key=lambda r:r['errorGainDb']),'pausePeakGainDb':db(float(np.max(abs(base[pause]))))-db(float(np.max(abs(actual[pause])))),'pauseBeforePeakDbfs':db(float(np.max(abs(base[pause])))),'pauseAfterPeakDbfs':db(float(np.max(abs(actual[pause]))))};rows.append(row);print(json.dumps({k:row[k]for k in ['id','speechErrorGainDb','worst100ms','pausePeakGainDb']}),flush=True)
clean=[r for r in rows if r['kind']=='control'and r['attenuationDb']==18];mixtures=[r for r in rows if r['kind']=='mixture'and r['attenuationDb']==18];hard=[r for r in rows if r['originalId']=='p268-mouse0-a18'];summary={'cases':len(rows),'minimumHardPauseGainDb':min(r['pausePeakGainDb']for r in hard),'worstQuietCleanWholeErrorGainDb':min(r['speechErrorGainDb']for r in clean),'worstQuietMixtureWholeErrorGainDb':min(r['speechErrorGainDb']for r in mixtures),'worstQuietClean100msErrorGainDb':min(r['worst100ms']['errorGainDb']for r in clean),'minimumMixturePauseGainDb':min(r['pausePeakGainDb']for r in rows if r['kind']=='mixture')};result={'status':'CHARACTERIZATION_ONLY','protocolSha256':sha(protocol_path),'originalNumericalGateStillFailed':protocol['initialNumericalGateStillFailed'],'summary':summary,'rows':rows,'boundary':plan['boundary']+' Human feedback covers only two original listening files; broad characterization is not new human/device/call/holdout acceptance.'};(root/(a.mode+'-audit-results.json')).write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(summary,indent=2))
