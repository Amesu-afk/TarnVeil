"""Fixed-clock full-error scoring of both post-model branches; targets used only here."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('corpus');p.add_argument('output');p.add_argument('--old');a=p.parse_args();corpus=Path(a.corpus).resolve();out=Path(a.output).resolve()
load=lambda p:json.loads(p.read_text(encoding='utf-8'))
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
manifest=load(corpus/'cases.json');run=load(out/'run.json');rows=[]
def read(p):
 x,sr=sf.read(p,dtype='float64');assert sr==48000 and x.ndim==1 and np.isfinite(x).all();return x
def rms(x):return float(np.sqrt(np.mean(x*x)))
def db(x):return float(20*np.log10(max(abs(x),1e-12)))
for scene,record in zip(manifest['cases'],run['rows'],strict=True):
 assert scene['id']==record['sceneId']
 for file,digest in record['files'].items():assert sha(out/file)==digest
 s=read(corpus/scene['target']);b=read(out/(scene['id']+'--baseline.wav'));y=read(out/(scene['id']+'--protected.wav'));assert len(s)==len(b)==len(y)
 row={'id':scene['id'],'condition':scene.get('condition'),'bitExact':bool(np.array_equal(b,y)),'protectedBins':record['protectedBins'],'windows':[]}
 if a.old:
  old=Path(a.old)/(scene['id']+'--chain.wav');row['oldBaselineBitExact']=bool(np.array_equal(b,read(old)))
 for label,start,end in [('echo',3,5.5),('early',6.5,9.5),('after',10.5,13.5),('echo-late',14.5,16.5),('late',17.5,19.5)]:
  sl=slice(int(start*48000),int(end*48000));ss=s[sl];bb=b[sl];yy=y[sl];be=rms(bb-ss);ye=rms(yy-ss);energy=float(np.dot(ss,ss))
  row['windows'].append({'label':label,'start':start,'end':end,'targetRms':rms(ss),'baselineErrorRms':be,'protectedErrorRms':ye,'errorGainDb':db(be)-db(ye),'addedRmsDb':db(rms(yy))-db(rms(bb)),'addedPeakDb':db(np.max(abs(yy)))-db(np.max(abs(bb))),'baselineGainDb':db(np.dot(ss,bb)/energy) if energy>1e-20 else None,'protectedGainDb':db(np.dot(ss,yy)/energy) if energy>1e-20 else None})
 rows.append(row)
speech=[{'id':r['id'],**w}for r in rows for w in r['windows']if w['targetRms']>1e-10]
silent=[{'id':r['id'],**w}for r in rows for w in r['windows']if w['targetRms']<=1e-10]
result={'scorerSha256':sha(Path(__file__)),'runSha256':sha(out/'run.json'),'manifestSha256':sha(corpus/'cases.json'),'rows':rows,'speechRegressionsOverPoint2Db':[w for w in speech if w['errorGainDb']<-.2],'silentAddedOverPoint2Db':[w for w in silent if max(w['addedRmsDb'],w['addedPeakDb'])>.2],'noEchoControls':[{'id':r['id'],'bitExact':r['bitExact']}for r in rows if str(r['condition']).startswith('no-echo')],'boundary':'Constructed mixtures, fixed304sample synthesis alignment in runner, no target fitting or lag search. Quiet inputs are attenuated public normal speech, not physical whispers.'}
(out/'scores.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps({k:result[k]for k in ['speechRegressionsOverPoint2Db','silentAddedOverPoint2Db','noEchoControls']}))
