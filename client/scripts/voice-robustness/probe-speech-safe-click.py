"""Replay current SmartNet WAVs; numerical quality checks are separate from inference."""
import argparse,hashlib,importlib.util,json,struct,os
from pathlib import Path
import numpy as np
import soundfile as sf

p=argparse.ArgumentParser();p.add_argument('corpus');p.add_argument('output');p.add_argument('--vad',required=True);a=p.parse_args()
corpus=Path(a.corpus).resolve();out=Path(a.output).resolve();out.mkdir(parents=True,exist_ok=True)
module=Path(__file__).with_name('speech-safe-spectral-click.py');spec=importlib.util.spec_from_file_location('trial',module);trial=importlib.util.module_from_spec(spec);spec.loader.exec_module(trial)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
manifest=load(corpus/'cases.json');base=load(corpus/'smartnet-v54-psa/run.json');expected={r['id']:r for r in base['rows']};vad=Path(a.vad).resolve();vad_run=load(vad/'run.json');vad_rows={r['id']:r for r in vad_run['rows']}
identity={'corpusSha256':sha(corpus/'cases.json'),'baseRunSha256':sha(corpus/'smartnet-v54-psa/run.json'),'processorSha256':sha(module),'runnerSha256':sha(Path(__file__)),'parameters':trial.PARAMETERS,'vadRunSha256':sha(vad/'run.json')}
assert not (out/'run.json').exists(),'Choose a new output directory'

def save(path,x):
 body=np.asarray(x,dtype='<f4').tobytes();data=struct.pack('<4sI4s4sIHHIIHH4sI',b'RIFF',36+len(body),b'WAVE',b'fmt ',16,3,1,48000,192000,4,32,b'data',len(body))+body
 with path.open('wb')as f:f.write(data);f.flush();os.fsync(f.fileno())

def read(path):
 x,sr=sf.read(path,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x

rms=lambda x:float(np.sqrt(np.mean(x*x)))
db=lambda x:float(20*np.log10(max(abs(float(x)),1e-20)))
rows=[];signals={}
for scene in manifest['cases']:
 path=corpus/'smartnet-v54-psa'/(scene['id']+'.wav');assert sha(path)==expected[scene['id']]['sha256']
 assert vad_rows[scene['id']].get('enhancedSha256',vad_rows[scene['id']]['inputSha256'])==sha(path);vp=vad/vad_rows[scene['id']]['file'];assert sha(vp)==vad_rows[scene['id']]['sha256']
 if vad_run.get('source')=='raw':assert vad_rows[scene['id']]['inputSha256']==sha(corpus/scene['input'])
 x=read(path);y,events=trial.process(x,load(vp));assert np.max(abs(y))<1
 save(out/(scene['id']+'.wav'),y);signals[scene['id']]=(x,y)
 rows.append({'id':scene['id'],'kind':scene['kind'],'speaker':scene['speaker'],'attenuationDb':scene['attenuationDb'],'inputSha256':sha(path),'sha256':sha(out/(scene['id']+'.wav')),'changedFrames':len(events),'events':events})
 print(scene['id'],len(events),flush=True)
(out/'run.json').write_text(json.dumps({**identity,'rows':rows,'boundary':'Offline bounded-future postprocess of the current model; detector receives only its waveform, never clean target/event positions. Development reuse, not native microphone or realtime proof.'},indent=2),encoding='utf-8')

scored=[]
for scene,row in zip(manifest['cases'],rows,strict=True):
 x,y=signals[scene['id']];s=read(corpus/scene['target']);speech=slice(3*48000,7*48000)
 result={k:row[k]for k in ['id','kind','speaker','attenuationDb','changedFrames']}
 result.update({'speechFullErrorGainDb':db(rms(x[speech]-s[speech]))-db(rms(y[speech]-s[speech])),'speechProjectionDeltaDb':db(np.dot(y[speech],s[speech]))-db(np.dot(x[speech],s[speech])),'wholePeakDifferenceDb':db(np.max(abs(y)))-db(np.max(abs(x)))})
 result['clicks']=[]
 if scene['kind']=='mixture':
  n=read(corpus/scene['noise']);before_control,after_control=signals[Path(scene['target']).stem]
  for event in scene['events']:
   lo=max(0,event-480);hi=min(len(x),event+5760)
   if lo>=48000 and hi<3*48000 or lo>int(7.25*48000)and hi<9*48000:kind='pause'
   elif lo>int(3.2*48000)and hi<int(6.8*48000)and rms(s[lo:hi])>10**(-42/20)*10**(-scene['attenuationDb']/20):kind='speech'
   else:continue
   sl=slice(lo,hi);bs=x[sl]-before_control[sl];cs=y[sl]-after_control[sl]
   result['clicks'].append({'sample':event,'kind':kind,'peakFullErrorGainDb':db(np.max(abs(x[sl]-s[sl])))-db(np.max(abs(y[sl]-s[sl]))),'rmsFullErrorGainDb':db(rms(x[sl]-s[sl]))-db(rms(y[sl]-s[sl])),'impactPeakGainDb':db(np.max(abs(bs)))-db(np.max(abs(cs))),'inputNoisePeakDbfs':db(np.max(abs(n[sl]))),'baselineErrorPeakDbfs':db(np.max(abs(x[sl]-s[sl]))),'candidateErrorPeakDbfs':db(np.max(abs(y[sl]-s[sl])))})
 scored.append(result)

clicks=[{'id':r['id'],**e}for r in scored for e in r['clicks']]
summary={'cases':len(rows),'cleanControls':sum(r['kind']=='control'for r in rows),'cleanRegressionsOverPoint2Db':[r for r in scored if r['kind']=='control'and r['speechFullErrorGainDb']<-.2],'mixedSpeechRegressionsOverPoint2Db':[r for r in scored if r['kind']=='mixture'and r['speechFullErrorGainDb']<-.2],'speechClickPeakGainDb':{k:float(np.percentile([e['peakFullErrorGainDb']for e in clicks if e['kind']=='speech'],q))for k,q in [('minimum',0),('p10',10),('median',50),('p90',90),('maximum',100)]},'speechClickPeakRegressionsOverPoint2Db':[e for e in clicks if e['kind']=='speech'and e['peakFullErrorGainDb']<-.2],'pauseClickPeakGainDb':{k:float(np.percentile([e['peakFullErrorGainDb']for e in clicks if e['kind']=='pause'],q))for k,q in [('minimum',0),('median',50),('maximum',100)]}}
(out/'scores.json').write_text(json.dumps({'runSha256':sha(out/'run.json'),'rows':scored,'summary':summary,'boundary':'Full error includes speech damage; paired-output impact includes nonlinear speech changes, not uniquely isolated clicks. All thresholds and detector decisions are independent of targets.'},indent=2),encoding='utf-8')
print(json.dumps(summary,indent=2))
