"""One fixed contextual weak-speech veto, exposed development only."""
import hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf

base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
source=base/'voice-click-fused-reserve-20261022'
root=base/'voice-quiet-context-20261022'
root.mkdir()
load=lambda p:json.loads(p.read_text(encoding='utf-8'))
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
db=lambda x:float(20*np.log10(max(float(x),1e-20)))
rms=lambda x:float(np.sqrt(np.mean(x*x)))
manifest=load(source/'click/cases.json');run=load(source/'click/quiet-repair1600/run.json')
oracle=source/'gain-envelope.py';ns={'np':np};exec(compile(oracle.read_text(),str(oracle),'exec'),ns)
parameters=dict(weakNnThreshold=.02,consecutive=2,trustedHistorySamples=48000,
                weakHoldSamples=4800,strongVadThreshold=.5,strongNnThreshold=.1,
                originalEnvelopeSha256=sha(oracle))
(root/'protocol-before-processing.json').write_text(json.dumps(dict(parameters=parameters,
  scriptSha256=sha(Path(__file__)),scope='30 EXPOSED development scenes. Fixed weak confirmation only within1s after independently strong speech. Weak evidence cannot renew trusted history. Targets score only. Original strict gates retained; no private audio or runtime change.'),indent=2))
(root/'output').mkdir();rows=[];pauses=[]
for scene in manifest['cases']:
 ident=scene['id'];rec=next(r for r in run['rows'] if r['id']==ident)
 nn=load(source/'click/quiet-repair1600'/rec['speechFile']);vad=load(source/'vad-cache'/(ident+'.json'))
 before,sr=sf.read(source/'click/quiet-repair1600'/(ident+'.wav'),dtype='float64');target,_=sf.read(source/'click'/scene['target'],dtype='float64');assert sr==48000
 old=ns['gain_envelope'](len(before),vad,nn);gain=old.copy();trusted=[]
 for i,p in enumerate(vad):
  if p>=.5:trusted.append((i+1)*1536)
 for i in range(1,len(nn)):
  if nn[i]>=.1 and nn[i-1]>=.1:trusted.append((i+1)*480)
 trusted.sort();last=-10**9;j=0;accepted=0
 for i in range(1,len(nn)):
  # Only strong decisions whose analysis endpoint is already at this NN time.
  now=(i+1)*480
  while j<len(trusted) and trusted[j]<=now:last=trusted[j];j+=1
  if now-last>48000 or min(nn[i-1],nn[i])<.02:continue
  lo=max(0,(i-1)*480-512);hi=min(len(gain),i*480+448+4800);accepted+=1
  gain[lo:hi]=1
  for start,end,ramp in [(max(0,lo-240),lo,True),(hi,min(len(gain),hi+240),False)]:
   if end<=start:continue
   env=np.linspace(10**(-18/20),1,end-start,endpoint=False) if ramp else np.linspace(1,10**(-18/20),end-start,endpoint=False)
   gain[start:end]=np.maximum(gain[start:end],env)
 a=(before*old).astype('float32').astype('float64');b=(before*gain).astype('float32').astype('float64')
 sf.write(root/'output'/(ident+'.wav'),b,48000,subtype='FLOAT')
 local=[]
 for start in range(144000,336000,4800):
  sl=slice(start,start+4800);local.append(dict(start=start/48000,errorGainVsModelDb=db(rms(before[sl]-target[sl]))-db(rms(b[sl]-target[sl])),targetRmsDbfs=db(rms(target[sl]))))
 row=dict(id=ident,kind=scene['kind'],attenuationDb=scene['attenuationDb'],weakSpans=accepted,
          speechErrorGainVsOldDb=db(rms(a[144000:336000]-target[144000:336000]))-db(rms(b[144000:336000]-target[144000:336000])),
          worst100ms=min(local,key=lambda r:r['errorGainVsModelDb']))
 rows.append(row)
 if scene['kind']=='mixture':
  for lo,hi in [(1,3),(7.2,9)]:
   sl=slice(round(lo*48000),round(hi*48000));assert np.max(abs(target[sl]))==0
   pauses.append(dict(id=ident,start=lo,attenuationDb=scene['attenuationDb'],peakRegressionVsOldDb=db(np.max(abs(b[sl])))-db(np.max(abs(a[sl])))))
clean=[r for r in rows if r['kind']=='control' and r['attenuationDb']==18]
summary=dict(cleanQuietWorst100msErrorGainVsModelDb=min(r['worst100ms']['errorGainVsModelDb']for r in clean),
             pauseWorstPeakRegressionVsOldDb=max(p['peakRegressionVsOldDb']for p in pauses),
             quietPauseMedianPeakRegressionVsOldDb=float(np.median([p['peakRegressionVsOldDb'] for p in pauses if p['attenuationDb']==18])))
gates=dict(clean100ms=summary['cleanQuietWorst100msErrorGainVsModelDb']>=-1,
           pauseRetention=summary['pauseWorstPeakRegressionVsOldDb']<=1)
(root/'results.json').write_text(json.dumps(dict(summary=summary,gates=gates,allPassed=all(gates.values()),rows=rows,pauses=pauses),indent=2))
print(json.dumps(dict(summary=summary,gates=gates)))
