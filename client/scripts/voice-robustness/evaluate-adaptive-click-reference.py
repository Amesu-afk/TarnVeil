"""Fixed public development check of per-stream acoustic noise references."""
import hashlib,importlib.util,json
from pathlib import Path
import numpy as np
import soundfile as sf
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-adaptive-click-reference-20261022';root.mkdir()
script=Path(__file__).with_name('adaptive-click-reference.py');spec=importlib.util.spec_from_file_location('trial',script);trial=importlib.util.module_from_spec(spec);spec.loader.exec_module(trial)
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();db=lambda x:float(20*np.log10(max(float(x),1e-20)));rms=lambda x:float(np.sqrt(np.mean(x*x)))
corpora=[Path('D:/RuDiscord_test/output/voice-quiet-click-repair-20261021/development/click'),base/'voice-click-fused-reserve-20261022/click']
(root/'protocol-before-processing.json').write_text(json.dumps(dict(parameters=trial.PARAMETERS,processorSha256=sha(script),runnerSha256=sha(Path(__file__)),corpora=[dict(path=str(c),sha256=sha(c/'cases.json'))for c in corpora],gates=dict(cleanWholeMaxRegressionDb=.2,clean100msMaxRegressionDb=1,overlapMedianMinGainDb=1,overlapP10MaxRegressionDb=.2),scope='68 exposed public development scenes. Online waveform references acquired only from the same past stream, not targets/noise files/events. No private voice or enrollment. Synthetic corpus repeats source tracks using np.resize; matching success must be validated on later genuinely different real clicks before any quality acceptance.'),indent=2))
(root/'processor-frozen.py').write_bytes(script.read_bytes());out=root/'output';out.mkdir();rows=[];events=[]
for corpus in corpora:
 manifest=load(corpus/'cases.json');run=load(corpus/'quiet-repair1600/run.json')
 for scene in manifest['cases']:
  ident=scene['id'];record=next(r for r in run['rows']if r['id']==ident);path=corpus/'quiet-repair1600'/(ident+'.wav');assert sha(path)==record['sha256']
  x,sr=sf.read(corpus/scene['input'],dtype='float64');y,_=sf.read(path,dtype='float64');target,_=sf.read(corpus/scene['target'],dtype='float64');assert sr==48000
  if corpus==corpora[1]:nn=load(path.parent/record['speechFile']);vad=load(corpus.parent/'vad-cache'/(ident+'.json'))
  else:
   cache=load(base/'voice-click-silero-fused-20261022/cache'/(ident+'.json'));assert cache['rawSha256']==sha(corpus/scene['input']);vad=cache['silero'];nn=load(path.parent/record['speechFile'])if record.get('speechFile')else cache['smartnet']
  z,details=trial.process(x,y,nn,vad);sf.write(out/(ident+'.wav'),z,48000,subtype='FLOAT');sl=slice(144000,336000)
  local=[]
  for start in range(144000,336000,4800):
   s=slice(start,start+4800);local.append(dict(start=start/48000,errorGainDb=db(rms(y[s]-target[s]))-db(rms(z[s]-target[s])),targetRmsDbfs=db(rms(target[s]))))
  row=dict(id=ident,kind=scene['kind'],speaker=scene['speaker'],attenuationDb=scene['attenuationDb'],speechErrorGainDb=db(rms(y[sl]-target[sl]))-db(rms(z[sl]-target[sl])),worst100ms=min(local,key=lambda r:r['errorGainDb']),**details);rows.append(row)
  if scene['kind']=='mixture':
   for event in scene['events']:
    lo,hi=event-480,event+5760
    if not(3.2*48000<lo<hi<6.8*48000):continue
    sl=slice(lo,hi)
    if rms(target[sl])<10**((-42-scene['attenuationDb'])/20):continue
    events.append(dict(id=ident,event=event,peakErrorGainDb=db(np.max(abs(y[sl]-target[sl])))-db(np.max(abs(z[sl]-target[sl]))),rmsErrorGainDb=db(rms(y[sl]-target[sl]))-db(rms(z[sl]-target[sl]))))
  print(json.dumps(dict(id=ident,templates=row['templates'],confirmed=row['confirmedTemplates'],repairs=len(row['repairs']),speechErrorGainDb=row['speechErrorGainDb'])),flush=True)
clean=[r for r in rows if r['kind']=='control'];gains=[r['peakErrorGainDb']for r in events];summary=dict(scenes=len(rows),speechEvents=len(events),repairs=sum(len(r['repairs'])for r in rows),cleanRepairs=sum(len(r['repairs'])for r in clean),cleanWorstWholeErrorGainDb=min(r['speechErrorGainDb']for r in clean),cleanWorst100msErrorGainDb=min(r['worst100ms']['errorGainDb']for r in clean),speechClickPeakGainMedianDb=float(np.median(gains)),speechClickPeakGainP10Db=float(np.percentile(gains,10)),speechClickPeakGainMinimumDb=min(gains),speechEventsImprovedOver1Db=sum(x>1 for x in gains))
gates=dict(cleanWhole=summary['cleanWorstWholeErrorGainDb']>=-.2,clean100ms=summary['cleanWorst100msErrorGainDb']>=-1,overlapMedian=summary['speechClickPeakGainMedianDb']>=1,overlapP10=summary['speechClickPeakGainP10Db']>=-.2)
(root/'results.json').write_text(json.dumps(dict(summary=summary,gates=gates,allPassed=all(gates.values()),rows=rows,events=events),indent=2));print(json.dumps(dict(summary=summary,gates=gates)),flush=True)
