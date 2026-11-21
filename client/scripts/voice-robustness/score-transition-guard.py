"""Aligned experimental branches; target is never an inference input."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('corpus');p.add_argument('output');p.add_argument('--previous');a=p.parse_args();corpus=Path(a.corpus).resolve();out=Path(a.output).resolve();previous=Path(a.previous).resolve()if a.previous else None;root=Path(__file__).resolve().parents[3]
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
manifest=load(corpus/'cases.json');run=load(out/'run.json');review=load(root/'output/voice-quiet-audibility-20261021/review.json');profiles=[n for n in run['profiles']if n!='v12'];rows=[]
def read(p):
 x,sr=sf.read(p,dtype='float64');assert sr==48000 and x.ndim==1 and np.isfinite(x).all();return x
def rms(x):return float(np.sqrt(np.mean(x*x)))
def db(x):return float(20*np.log10(max(abs(float(x)),1e-12)))
for scene,record in zip(manifest['cases'],run['rows'],strict=True):
 assert scene['id']==record['sceneId']
 for file,digest in record['files'].items():assert sha(out/file)==digest
 target=read(corpus/scene['target']);v12=read(out/(scene['id']+'--v12.wav'))
 if previous:
  old=read(previous/(scene['id']+'--protected.wav'));assert np.array_equal(old,v12),('Nonreproducible baseline',scene['id'])
 outputs={n:read(out/(scene['id']+'--'+n+'.wav'))for n in profiles};assert len(target)==len(v12)and all(len(x)==len(v12)for x in outputs.values())
 row={'id':scene['id'],'condition':scene.get('condition'),'v12ReproducedExactly':True if previous else None,'bitExactToV12':{n:bool(np.array_equal(x,v12))for n,x in outputs.items()},'stats':record['stats'],'windows':[],'diagnosticShortWindows':[]}
 broad=[('echo',3,5.5),('early',6.5,9.5),('after',10.5,13.5),('echo-late',14.5,16.5),('late',17.5,19.5)];short=[('diagnostic',w['startSeconds'],w['endSeconds'])for w in review['hardFrames']if w['id']==scene['id']]
 for collection,windows in [('windows',broad),('diagnosticShortWindows',short)]:
  for label,start,end in windows:
   sl=slice(round(start*48000),round(end*48000));s=target[sl];b=v12[sl];bp=rms(b-s);energy=float(np.dot(s,s));w={'label':label,'start':start,'end':end,'targetRms':rms(s),'v12ErrorRms':bp,'v12GainDb':db(np.dot(s,b)/energy)if energy>1e-20 else None,'profiles':{}}
   for n,x in outputs.items():
    y=x[sl];yp=rms(y-s);w['profiles'][n]={'errorGainDb':db(bp)-db(yp),'gainDb':db(np.dot(s,y)/energy)if energy>1e-20 else None,'addedRmsDb':db(rms(y))-db(rms(b)),'addedPeakDb':db(np.max(abs(y)))-db(np.max(abs(b)))}
   row[collection].append(w)
 rows.append(row)
summary={}
for name in profiles:
 speech=[{'id':r['id'],**w,**w['profiles'][name]}for r in rows for w in r['windows']if w['targetRms']>1e-10];silent=[{'id':r['id'],**w,**w['profiles'][name]}for r in rows for w in r['windows']if w['targetRms']<=1e-10];short=[{'id':r['id'],**w,**w['profiles'][name]}for r in rows for w in r['diagnosticShortWindows']];summary[name]={'speechRegressionsOverPoint2Db':[w for w in speech if w['errorGainDb']<-.2],'silentAddedOverPoint2Db':[w for w in silent if max(w['addedRmsDb'],w['addedPeakDb'])>.2],'noEchoControls':[{'id':r['id'],'bitExact':r['bitExactToV12'][name]}for r in rows if str(r['condition']).startswith('no-echo')],'speechErrorGainRangeDb':[min((w['errorGainDb']for w in speech),default=0),max((w['errorGainDb']for w in speech),default=0)],'maxSilentAddedRmsDb':max((w['addedRmsDb']for w in silent),default=0),'maxSilentAddedPeakDb':max((w['addedPeakDb']for w in silent),default=0),'shortDiagnosticGains':sorted([{'id':w['id'],'start':w['start'],'v12GainDb':w['v12GainDb'],'candidateGainDb':w['gainDb'],'voiceGainDifferenceDb':w['gainDb']-w['v12GainDb'],'errorGainDb':w['errorGainDb']}for w in short],key=lambda w:w['errorGainDb'],reverse=True)}
result={'scorerSha256':sha(Path(__file__)),'runSha256':sha(out/'run.json'),'manifestSha256':sha(corpus/'cases.json'),'rows':rows,'summary':summary,'boundary':'Constructed public mixtures; development/fresh status recorded by stage manifest. Baseline v12 reproduced exactly. Fixed304sample alignment;100ms windows are diagnostic, not labelled words. Any user annotations belong in a separate evidence file.'}
(out/'scores.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps({n:{k:v for k,v in d.items()if k!='shortDiagnosticGains'}for n,d in summary.items()},indent=2))
