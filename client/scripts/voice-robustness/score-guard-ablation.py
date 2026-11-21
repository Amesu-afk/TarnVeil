"""Isolate changes from quiet protection against verified paired synthesis."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--corpus',required=True);p.add_argument('--base-model',default='smartnet-v54-psa');a=p.parse_args()
base=Path(a.corpus).resolve();manifest=json.loads((base/'cases.json').read_text('utf-8'));raw_name=a.base_model+'-guard-off'
load=lambda p:json.loads(p.read_text('utf-8'))
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
before_run=load(base/a.base_model/'run.json');after_run=load(base/raw_name/'run.json')
assert after_run['baselineRunSha256']==sha(base/a.base_model/'run.json')
def read(p):
    x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
def db(v):return float(20*np.log10(max(float(v),1e-12)))
def rms(x):return float(np.sqrt(np.mean(x*x)))
def quality(y,s):
    gain=float(np.dot(y,s)/max(np.dot(s,s),1e-24));return {'siSdrDb':db(rms(s*gain))-db(rms(y-s*gain)),'gainDb':db(abs(gain))}
def dist(v):
    v=[x for x in v if x is not None];return {'min':min(v) if v else None,'median':float(np.median(v)) if v else None,'max':max(v) if v else None}
for name,run in [(a.base_model,before_run),(raw_name,after_run)]:
    assert run['corpusSha256']==sha(base/'cases.json')
    assert len(run['rows'])==len(manifest['cases']) and {r['id'] for r in run['rows']}=={c['id'] for c in manifest['cases']}
    for r in run['rows']:assert sha(base/name/(r['id']+'.wav'))==r['sha256']
rows=[]
for c in manifest['cases']:
    old=read(base/a.base_model/(c['id']+'.wav'));new=read(base/raw_name/(c['id']+'.wav'));target=read(base/c['target'])
    sl=slice(3*48000,7*48000);q0=quality(old[sl],target[sl]);q1=quality(new[sl],target[sl]);events=[];pauses=[]
    if c['kind']=='mixture':
        for at in c['events']:
            lo=max(0,at-480);hi=min(len(old),at+5760)
            if lo>int(3.2*48000) and hi<int(6.8*48000) and rms(target[lo:hi])>10**(-42/20)*10**(-c['attenuationDb']/20):
                events.append(db(np.max(abs(old[lo:hi]-target[lo:hi])))-db(np.max(abs(new[lo:hi]-target[lo:hi]))))
            elif (lo>=48000 and hi<3*48000) or (lo>int(7.25*48000) and hi<9*48000):pauses.append(db(np.max(abs(old[lo:hi])))-db(np.max(abs(new[lo:hi]))))
    rows.append({'id':c['id'],'kind':c['kind'],'attenuationDb':c['attenuationDb'],'siSdrDeltaDb':q1['siSdrDb']-q0['siSdrDb'],'voiceGainDeltaDb':q1['gainDb']-q0['gainDb'],'eventPeakImprovementDb':dist(events),'pausePeakImprovementDb':dist(pauses),'changedBlocks':next(r['changedBlocks'] for r in after_run['rows'] if r['id']==c['id'])})
summary={}
for level in [0,18]:
    group=[r for r in rows if r['attenuationDb']==level];mix=[r for r in group if r['kind']=='mixture'];clean=[r for r in group if r['kind']=='control']
    summary[str(level)]={'scenes':len(group),'eventPeakImprovementDb':dist([r['eventPeakImprovementDb']['median'] for r in mix]),'pausePeakImprovementDb':dist([r['pausePeakImprovementDb']['median'] for r in mix]),'cleanSiSdrDeltaDb':dist([r['siSdrDeltaDb'] for r in clean]),'cleanVoiceGainDeltaDb':dist([r['voiceGainDeltaDb'] for r in clean]),'noGuardChangeScenes':sum(r['changedBlocks']==0 for r in group)}
result={'baseModel':a.base_model,'rawModel':raw_name,'protectedReproductionExact':all(r['protectedMatchesFrozen'] for r in after_run['rows']),'runSha256':sha(base/raw_name/'run.json'),'metricSha256':sha(Path(__file__)),'summary':summary,'rows':rows,'boundary':'Removing only the quiet guard. Positive peak delta means improvement; negative means worse. Same inference produces both paths; protected path verified byte-exact to frozen baseline. Event times/clean tracks used only for scoring. Not a proposed production profile.'}
(base/(raw_name+'-analysis.json')).write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(summary,indent=2))
