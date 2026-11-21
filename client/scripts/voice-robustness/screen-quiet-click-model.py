"""Full-error, clean100ms and per-event checks against the shipped model."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('corpus');p.add_argument('candidate');a=p.parse_args();corpus=Path(a.corpus).resolve();out=corpus/a.candidate
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'));rms=lambda x:float(np.sqrt(np.mean(x*x)));db=lambda x:float(20*np.log10(max(abs(float(x)),1e-20)))
def read(p):
 x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
manifest=load(corpus/'cases.json');run=load(out/'run.json');base=load(corpus/'smartnet-v54-psa/run.json');assert run['corpusSha256']==base['corpusSha256']==sha(corpus/'cases.json');assert run['profile']==base['profile']=='protect12-bounded-v1';rows=[]
for scene,record in zip(manifest['cases'],run['rows'],strict=True):
 assert scene['id']==record['id'];ident=scene['id'];before=corpus/'smartnet-v54-psa'/(ident+'.wav');after=out/(ident+'.wav');br=next(r for r in base['rows']if r['id']==ident)
 assert sha(Path(scene['input'])if Path(scene['input']).is_absolute()else corpus/scene['input'])==record['inputSha256']==br['inputSha256']
 assert sha(before)==br['sha256']and sha(after)==record['sha256'];x=read(before);y=read(after);target=read(corpus/scene['target']);sl=slice(144000,336000)
 r={'id':ident,'kind':scene['kind'],'attenuationDb':scene['attenuationDb'],'speechErrorGainDb':db(rms(x[sl]-target[sl]))-db(rms(y[sl]-target[sl])),'speechProjectionDeltaDb':db(np.dot(y[sl],target[sl]))-db(np.dot(x[sl],target[sl])),'clean100msRegressions':[],'events':[]}
 if scene['kind']=='control':
  for at in range(144000,336000,4800):
   ss=slice(at,at+4800)
   if rms(target[ss])<1e-9:continue
   e=x[ss]-target[ss];f=y[ss]-target[ss];gain=db(rms(e))-db(rms(f));peak=db(np.max(abs(e)))-db(np.max(abs(f)))
   if min(gain,peak)<-.2:r['clean100msRegressions'].append({'start':at/48000,'rmsErrorGainDb':gain,'peakErrorGainDb':peak,'beforePeakDbfs':db(np.max(abs(e))),'afterPeakDbfs':db(np.max(abs(f)))})
 for at in scene.get('events',[]):
  lo=max(0,at-480);hi=min(len(x),at+5760)
  if lo>=48000 and hi<144000 or lo>348000 and hi<432000:kind='pause'
  elif lo>153600 and hi<326400 and rms(target[lo:hi])>10**(-42/20)*10**(-scene['attenuationDb']/20):kind='speech'
  else:continue
  ss=slice(lo,hi);e=x[ss]-target[ss];f=y[ss]-target[ss];r['events'].append({'sample':at,'kind':kind,'peakErrorGainDb':db(np.max(abs(e)))-db(np.max(abs(f))),'rmsErrorGainDb':db(rms(e))-db(rms(f)),'beforePeakDbfs':db(np.max(abs(e))),'afterPeakDbfs':db(np.max(abs(f)))})
 rows.append(r)
events=[{'id':r['id'],'attenuationDb':r['attenuationDb'],**e}for r in rows for e in r['events']]
def dist(level,kind):
 group=[e['peakErrorGainDb']for e in events if e['attenuationDb']==level and e['kind']==kind]
 return {'count':len(group),'min':min(group)if group else None,'median':float(np.median(group))if group else None,'p10':float(np.percentile(group,10))if group else None,'max':max(group)if group else None,'regressionsOverPoint2':sum(v<-.2 for v in group)}
summary={'cleanRegressedCases':[r['id']for r in rows if r['kind']=='control'and r['clean100msRegressions']],'speechWindowRegressedCases':[r['id']for r in rows if r['speechErrorGainDb']<-.2],'quietPause':dist(18,'pause'),'quietSpeechClicks':dist(18,'speech'),'normalPause':dist(0,'pause'),'normalSpeechClicks':dist(0,'speech')}
summary['passesDevelopment']=not summary['cleanRegressedCases']and not summary['speechWindowRegressedCases']and summary['quietPause']['median']is not None and summary['quietPause']['median']>=3 and summary['quietSpeechClicks']['regressionsOverPoint2']==0 and summary['normalSpeechClicks']['regressionsOverPoint2']==0
result={'scorerSha256':sha(Path(__file__)),'runSha256':sha(out/'run.json'),'rows':rows,'summary':summary,'boundary':'Reused development or separately marked validation. All comparisons include the production quiet guard. Speech error includes induced speech distortion, not uniquely separated click noise. Numerical screen is not listening acceptance.'};(out/'screen.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(summary,indent=2))
