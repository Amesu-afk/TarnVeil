import json,hashlib
from pathlib import Path
import numpy as np
import soundfile as sf
repo=Path(__file__).resolve().parents[3];out=repo/'output/voice-pipeline-audit-20261021/removed-stages';corpus=repo/'output/voice-robustness-20261018/click-holdout/click'
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();rms=lambda x:float(np.sqrt(np.mean(x*x)));db=lambda x:float(20*np.log10(max(abs(float(x)),1e-20)))
def read(p):
 x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
manifest=load(corpus/'cases.json');scenes={c['id']:c for c in manifest['cases']};run=load(out/'run.json');rows=[]
for record in run['rows']:
 scene=scenes[record['id']];assert sha(corpus/scene['input'])==record['inputSha256']
 for f,h in record['files'].items():assert sha(out/f)==h
 target=read(corpus/scene['target']);base=read(out/(scene['id']+'--current.wav'));row={'id':scene['id'],'kind':scene['kind'],'attenuationDb':scene['attenuationDb'],'variants':{}}
 for variant in ['restoreClickV2','restoreMask']:
  y=read(out/(scene['id']+'--'+variant+'.wav'));r={'speechErrorGainDb':db(rms(base[144000:336000]-target[144000:336000]))-db(rms(y[144000:336000]-target[144000:336000])),'speechProjectionDeltaDb':db(np.dot(y[144000:336000],target[144000:336000]))-db(np.dot(base[144000:336000],target[144000:336000])),'cleanShortRegressions':[],'events':[]}
  if scene['kind']=='control':
   for at in range(144000,336000,4800):
    sl=slice(at,at+4800)
    if rms(target[sl])<1e-9:continue
    a=base[sl]-target[sl];b=y[sl]-target[sl];gain=db(rms(a))-db(rms(b));peak=db(np.max(abs(a)))-db(np.max(abs(b)))
    if min(gain,peak)<-.2:r['cleanShortRegressions'].append({'start':at/48000,'rmsErrorGainDb':gain,'peakErrorGainDb':peak,'baselineErrorPeakDbfs':db(np.max(abs(a))),'candidateErrorPeakDbfs':db(np.max(abs(b)))})
  for sample in scene.get('events',[]):
   lo=max(0,sample-480);hi=min(len(base),sample+5760)
   if lo>=48000 and hi<144000 or lo>348000 and hi<432000:kind='pause'
   elif lo>153600 and hi<326400 and rms(target[lo:hi])>10**(-42/20)*10**(-scene['attenuationDb']/20):kind='speech'
   else:continue
   sl=slice(lo,hi);r['events'].append({'sample':sample,'kind':kind,'peakErrorGainDb':db(np.max(abs(base[sl]-target[sl])))-db(np.max(abs(y[sl]-target[sl]))),'rmsErrorGainDb':db(rms(base[sl]-target[sl]))-db(rms(y[sl]-target[sl]))})
  row['variants'][variant]=r
 rows.append(row)
summary={}
for variant in ['restoreClickV2','restoreMask']:
 d={'cleanRegressedCases':[r['id']for r in rows if r['kind']=='control'and r['variants'][variant]['cleanShortRegressions']],'speechWindowRegressedCases':[r['id']for r in rows if r['variants'][variant]['speechErrorGainDb']<-.2]}
 for kind in ['pause','speech']:
  values=[e['peakErrorGainDb']for r in rows for e in r['variants'][variant]['events']if e['kind']==kind];d[kind]={'count':len(values),'min':min(values),'median':float(np.median(values)),'max':max(values),'regressionsOverPoint2':sum(v<-.2 for v in values)}
 summary[variant]=d
result={'runSha256':sha(out/'run.json'),'scorerSha256':sha(Path(__file__)),'rows':rows,'summary':summary,'boundary':'Eight archived controls/mixtures, not a broad independent benchmark. Full error includes speech damage. Restoring one stage on the current model/profile is a counterfactual, not an exact old-release restoration or listening acceptance.'}
(out/'scores.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(summary,indent=2))
