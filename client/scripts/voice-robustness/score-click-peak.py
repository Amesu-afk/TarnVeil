"""Evaluate complete pause windows and quiet speech against a fixed listened model."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--root',default='output/voice-click-peak-20261021');p.add_argument('--candidate',default='quiet-peak800');a=p.parse_args();repo=Path(__file__).resolve().parents[3];root=(repo/a.root).resolve();corpus=repo/'output/voice-quiet-click-repair-20261021/development/click';sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'));db=lambda v:float(20*np.log10(max(abs(float(v)),1e-20)));rms=lambda x:float(np.sqrt(np.mean(x*x)))
plan=load(root/'evaluation-before-inference.json');reference_corpus=(repo/plan.get('referenceCorpus',str(corpus))).resolve();corpus=(repo/plan.get('corpus',str(corpus))).resolve();manifest=load(corpus/'cases.json');names=['smartnet-v54-psa','quiet-repair1600',a.candidate];folders={name:corpus if name==a.candidate else reference_corpus for name in names};runs={name:load(folders[name]/name/'run.json')for name in names};assert all(r['corpusSha256']==sha(corpus/'cases.json')and r['profile']=='protect12-bounded-v1'for r in runs.values());assert runs[a.candidate]['modelSha256']==plan['candidateSha256'];rows=[];pauses=[]
if 'releaseSourceSha256'in plan:assert runs[a.candidate]['releaseSourceSha256']==plan['releaseSourceSha256']and sha(Path(plan['releaseSource']))==plan['releaseSourceSha256']
def read(path):
 x,sr=sf.read(path,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
for scene in manifest['cases']:
 x={};ident=scene['id']
 for name in names:
  path=folders[name]/name/(ident+'.wav');record=next(r for r in runs[name]['rows']if r['id']==ident);assert sha(path)==record['sha256']and sha(Path(scene['input']))==record['inputSha256'];x[name]=read(path)
 target=read(Path(scene['target']));sl=slice(144000,336000);errors={name:db(rms(y[sl]-target[sl]))for name,y in x.items()};row={'id':ident,'kind':scene['kind'],'attenuationDb':scene['attenuationDb'],'speechErrorRmsDbfs':errors,'speechErrorGainVsListenedDb':errors['quiet-repair1600']-errors[a.candidate]};rows.append(row)
 if scene['kind']!='mixture':continue
 for start,end in plan['pauseWindows']:
  lo=round(start*48000);hi=round(end*48000);assert np.max(abs(target[lo:hi]))==0
  peaks={name:db(np.max(abs(y[lo:hi])))for name,y in x.items()};pauses.append({'id':ident,'attenuationDb':scene['attenuationDb'],'start':start,'end':end,'peakDbfs':peaks,'gainVsListenedDb':peaks['quiet-repair1600']-peaks[a.candidate],'gainVsShippingDb':peaks['smartnet-v54-psa']-peaks[a.candidate]})
def dist(level,key):
 v=[r[key]for r in pauses if r['attenuationDb']==level];return {'count':len(v),'median':float(np.median(v)),'min':min(v),'max':max(v),'regressionsOverPoint2':sum(x<-.2 for x in v)}
g=plan['gates'];hard=next(r for r in pauses if r['id']==g['hardQuietScene']and r['start']==1);quiet_clean=[r for r in rows if r['kind']=='control'and r['attenuationDb']==18];quiet_mix=[r for r in rows if r['kind']=='mixture'and r['attenuationDb']==18];quiet=dist(18,'gainVsListenedDb');normal=dist(0,'gainVsListenedDb');clean=min(r['speechErrorGainVsListenedDb']for r in quiet_clean);mixed=min(r['speechErrorGainVsListenedDb']for r in quiet_mix)
gate={'hardQuietPeak':hard['gainVsListenedDb']>=g['hardQuietPausePeakImprovementMinDb'],'quietPauseRetention':quiet['min']>=-g['quietPauseWorstRegressionMaxDb'],'normalPauseRetention':normal['min']>=-g['normalPauseWorstRegressionMaxDb'],'quietCleanRetention':clean>=-g['quietCleanWholeErrorRegressionMaxDb'],'quietMixtureRetention':mixed>=-g['quietMixtureWholeErrorRegressionMaxDb']}
result={'modelSha256':runs[a.candidate]['modelSha256'],'scorerSha256':sha(Path(__file__)),'evaluationPlanSha256':sha(root/'evaluation-before-inference.json'),'rows':rows,'pauses':pauses,'summary':{'gate':gate,'passesGate':all(gate.values()),'hardQuietPause':hard,'quietPausesVsListened':quiet,'normalPausesVsListened':normal,'quietPausesVsShipping':dist(18,'gainVsShippingDb'),'worstQuietCleanErrorGainVsListenedDb':clean,'worstQuietMixtureErrorGainVsListenedDb':mixed},'boundary':'Known development, complete pauses including weak tails and source boundaries. Speech error is not intelligibility or isolated noise. Original strict checks and human feedback remain separate; no fresh reserve or promotion.'};(root/'pause-screen.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(result['summary'],indent=2))
