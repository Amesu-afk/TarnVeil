"""Same production WASM/DSP comparison; exposed public development only."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
p=argparse.ArgumentParser();p.add_argument('--root',default=str(base/'voice-overlap-decoder-20261022'));p.add_argument('--candidate',default='decoder400');args=p.parse_args();root=Path(args.root).resolve();corpus=root/'screen'
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
db=lambda x:float(20*np.log10(max(float(x),1e-20)));rms=lambda x:float(np.sqrt(np.mean(x*x)))
manifest=load(corpus/'cases.json');run=load(corpus/args.candidate/'run.json');training=load(root/'training-result.json')
assert run['complete'] and run['modelSha256']==training.get('runtimeMainModelSha256',training['onnxSha256']) and run['corpusSha256']==sha(corpus/'cases.json')
assert not(root/'screen-results.json').exists()
def read(path):
 x,sr=sf.read(path,dtype='float64');assert sr==48000 and len(x)==480000;return x
rows=[];events=[];pauses=[]
for scene in manifest['cases']:
 ident=scene['id'];record=next(r for r in run['rows']if r['id']==ident);path=corpus/args.candidate/(ident+'.wav');bp=Path(scene['baselineFile']);assert sha(path)==record['sha256']and sha(bp)==scene['baselineRecord']['sha256']
 a,b,target=read(bp),read(path),read(Path(scene['target']));sl=slice(144000,336000)
 windows=[]
 for start in range(144000,336000,4800):
  s=slice(start,start+4800);windows.append(dict(start=start/48000,targetRmsDbfs=db(rms(target[s])),errorGainDb=db(rms(a[s]-target[s]))-db(rms(b[s]-target[s])),absoluteBeforeErrorDbfs=db(rms(a[s]-target[s])),absoluteAfterErrorDbfs=db(rms(b[s]-target[s]))))
 row=dict(id=ident,kind=scene['kind'],attenuationDb=scene['attenuationDb'],speechErrorGainDb=db(rms(a[sl]-target[sl]))-db(rms(b[sl]-target[sl])),worst100ms=min(windows,key=lambda r:r['errorGainDb']),worstActive100ms=min((r for r in windows if r['targetRmsDbfs']>-90),key=lambda r:r['errorGainDb']),speechProbabilityMaxDifference=None)
 previous=scene['baselineRecord'].get('speechFile')
 if previous:
  old=load(bp.parent/previous);new=load(path.parent/record['speechFile']);row['speechProbabilityMaxDifference']=float(np.max(abs(np.array(old)-np.array(new))))
  if training.get('frozenEncoderMemoryAndAuxiliaryExact'):assert row['speechProbabilityMaxDifference']<1e-12
 rows.append(row)
 if scene['kind']=='mixture':
  for event in scene['events']:
   lo,hi=event-480,event+5760
   if not(3.2*48000<lo<hi<6.8*48000):continue
   sl=slice(lo,hi)
   if rms(target[sl])<10**((-42-scene['attenuationDb'])/20):continue
   events.append(dict(id=ident,event=event,peakErrorGainDb=db(np.max(abs(a[sl]-target[sl])))-db(np.max(abs(b[sl]-target[sl]))),rmsErrorGainDb=db(rms(a[sl]-target[sl]))-db(rms(b[sl]-target[sl]))))
  for lo,hi in [(1,3),(7.2,9)]:
   sl=slice(round(lo*48000),round(hi*48000));assert np.max(abs(target[sl]))==0
   pauses.append(dict(id=ident,start=lo,peakGainDb=db(np.max(abs(a[sl])))-db(np.max(abs(b[sl])))))
clean=[r for r in rows if r['kind']=='control'];mix=[r for r in rows if r['kind']=='mixture'and r['attenuationDb']==18];gains=[r['peakErrorGainDb']for r in events]
summary=dict(scenes=len(rows),speechEvents=len(events),cleanWorstWholeErrorGainDb=min(r['speechErrorGainDb']for r in clean),cleanWorst100msErrorGainDb=min(r['worst100ms']['errorGainDb']for r in clean),cleanWorstActive100msErrorGainDb=min(r['worstActive100ms']['errorGainDb']for r in clean),quietMixedWorstWholeErrorGainDb=min(r['speechErrorGainDb']for r in mix),speechClickPeakGainMedianDb=float(np.median(gains)),speechClickPeakGainP10Db=float(np.percentile(gains,10)),speechClickPeakGainMinimumDb=min(gains),pauseWorstPeakGainDb=min(r['peakGainDb']for r in pauses))
gates=dict(cleanWhole=summary['cleanWorstWholeErrorGainDb']>=-.2,clean100ms=summary['cleanWorst100msErrorGainDb']>=-1,quietMixture=summary['quietMixedWorstWholeErrorGainDb']>=-.2,overlapMedian=summary['speechClickPeakGainMedianDb']>=1,overlapP10=summary['speechClickPeakGainP10Db']>=-.2,pauseRetention=summary['pauseWorstPeakGainDb']>=-.2)
result=dict(summary=summary,gates=gates,allPassed=all(gates.values()),rows=rows,events=events,pauses=pauses,trainingResultSha256=sha(root/'training-result.json'),runSha256=sha(corpus/args.candidate/'run.json'),boundary='Same WASM,guard,DSP and fixed304 alignment. Original strict100ms gate retained, separately annotate active windows. Known public development only; full error includes speech damage. No personal voice, live capture or publication. Full-model variants may change auxiliary speech evidence; this is reported and not waived by primary-output scores.')
(root/'screen-results.json').write_text(json.dumps(result,indent=2));print(json.dumps(dict(summary=summary,gates=gates),indent=2))
