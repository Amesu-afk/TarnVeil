"""Matched same-clock A/B/C comparison; never tunes model, guard or source timing."""
import hashlib,json,shutil
from pathlib import Path
import numpy as np
import soundfile as sf

repo=Path('D:/RuDiscord_test');base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-production-ab-20261023'
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8-sig'))
plan=load(root/'comparison-plan.json');manifest=load(root/'cases.json');scenes=manifest['cases']
reserve=load(root/'reserve/production-current/run.json');assert reserve['complete']and reserve['modelSha256']==plan['productionModelSha256']
assert reserve['corpusSha256']==sha(root/'reserve/cases.json')
envelope=base/'voice-click-silero-default05-20261022/gain-envelope.py';assert sha(envelope)==plan['pauseEnvelopeSha256']
namespace={'np':np};exec(compile(envelope.read_text(),str(envelope),'exec'),namespace)
out=root/'candidate-full';out.mkdir();signals={};rows=[];pauses=[];events=[];clean_windows=[]
reserve_results=load(base/'voice-click-fused-reserve-20261022/results.json')
evaluation=dict(scriptSha256=sha(Path(__file__)),comparisonPlanSha256=sha(root/'comparison-plan.json'),
    differencePairs=['B-A','C-A','C-B'],numericalWinRegressionDb=.2,
    metricViews='All pause windows and separately those with production peak>=-90dBFS (a numeric filter, not an audibility threshold). Original eligible source-event windows. All speech100ms and separately targetRMS>-90dBFS.',
    examples='Median quiet-pause window scene; fixed p269-mouse1-a18 overlap; worst active100ms quiet clean speech, full4s context. One shared target-based gain per example, no separate normalization.')
(root/'evaluation-before-scoring.json').write_text(json.dumps(evaluation,indent=2));shutil.copyfile(Path(__file__),root/Path(__file__).name)
def read(p):
    x,sr=sf.read(p,dtype='float64');assert sr==48000 and x.shape==(480000,)and np.isfinite(x).all();return x
def rms(x):return float(np.sqrt(np.mean(x*x)))
def db(x):return float(20*np.log10(max(float(x),1e-20)))
def gain(a,b):return db(a)-db(b)
pairs=[('B-A','A','B'),('C-A','A','C'),('C-B','B','C')]
for scene in scenes:
    ident=scene['id'];bp=Path(scene['candidateCoreFile']);record=scene['candidateCoreRecord']
    assert sha(bp)==record['sha256']and sha(Path(scene['input']))==record['inputSha256']
    if scene['group']=='development38':
        ap=Path(scene['productionFile']);ar=scene['productionRecord']
        cache=base/'voice-click-silero-fused-20261022/cache'/(ident+'.json');saved=load(cache)
        assert saved['rawSha256']==record['inputSha256'];vad=saved['silero'];nn=saved['smartnet']
        old_full=base/'voice-click-silero-default05-20261022/coverage'/(ident+'.wav')
    else:
        ar=next(r for r in reserve['rows']if r['id']==ident);ap=root/'reserve/production-current'/(ident+'.wav')
        previous=next(r for r in reserve_results['rows']if r['id']==ident)
        cache=base/'voice-click-fused-reserve-20261022/vad-cache'/(ident+'.json');assert sha(cache)==previous['vadCacheSha256']and previous['rawSha256']==record['inputSha256']
        vad=load(cache);side=bp.parent/record['speechFile'];assert sha(side)==record['speechSha256'];nn=load(side)
        old_full=base/'voice-click-fused-reserve-20261022/fused-output'/(ident+'.wav')
    assert sha(ap)==ar['sha256']and ar['inputSha256']==record['inputSha256']
    a,b=read(ap),read(bp);target=read(Path(scene['target']))
    c=(b*namespace['gain_envelope'](len(b),vad,nn)).astype('float32').astype('float64')
    assert np.array_equal(c,read(old_full)),ident
    cp=out/(ident+'.wav');sf.write(cp,c,48000,subtype='FLOAT')
    x={'A':a,'B':b,'C':c,'target':target};signals[ident]=x;section=slice(144000,336000)
    errors={k:db(rms(x[k][section]-target[section]))for k in ['A','B','C']}
    projected={k:db(abs(np.dot(x[k][section],target[section]))/max(np.dot(target[section],target[section]),1e-30))for k in ['A','B','C']}
    window_rows=[]
    for start in range(144000,336000,4800):
        s=slice(start,start+4800);err={k:db(rms(x[k][s]-target[s]))for k in ['A','B','C']}
        w=dict(id=ident,start=start/48000,targetRmsDbfs=db(rms(target[s])),errorRmsDbfs=err,gainDb={label:err[old]-err[new]for label,old,new in pairs})
        window_rows.append(w)
        if scene['kind']=='control':clean_windows.append(w)
    row=dict(id=ident,kind=scene['kind'],speaker=scene['speaker'],attenuationDb=scene['attenuationDb'],group=scene['group'],
        targetRmsDbfs=db(rms(target[section])),speechErrorRmsDbfs=errors,speechErrorGainDb={label:errors[old]-errors[new]for label,old,new in pairs},
        targetProjectionDb=projected,projectionGainDb={label:projected[new]-projected[old]for label,old,new in pairs},
        worst100ms={label:min(window_rows,key=lambda w:w['gainDb'][label])for label,_,_ in pairs},
        worstActive100ms={label:min((w for w in window_rows if w['targetRmsDbfs']>-90),key=lambda w:w['gainDb'][label])for label,_,_ in pairs},
        hashes=dict(input=record['inputSha256'],A=sha(ap),B=sha(bp),C=sha(cp),target=sha(Path(scene['target']))),candidateFullExactPreviouslyTestedOutput=True)
    rows.append(row)
    if scene['kind']=='mixture':
        for lo,hi in [(1,3),(7.2,9)]:
            s=slice(round(lo*48000),round(hi*48000));assert np.max(abs(target[s]))==0
            peak={k:db(abs(x[k][s]).max())for k in ['A','B','C']};power={k:db(rms(x[k][s]))for k in ['A','B','C']}
            pauses.append(dict(id=ident,attenuationDb=scene['attenuationDb'],start=lo,end=hi,peakDbfs=peak,rmsDbfs=power,
                peakGainDb={label:peak[old]-peak[new]for label,old,new in pairs},rmsGainDb={label:power[old]-power[new]for label,old,new in pairs}))
        for event in scene['events']:
            lo,hi=event-480,event+5760
            if lo>=48000 and hi<144000 or lo>348000 and hi<432000:kind='pause'
            elif 3.2*48000<lo<hi<6.8*48000 and rms(target[lo:hi])>10**((-42-scene['attenuationDb'])/20):kind='speech'
            else:continue
            s=slice(lo,hi);err={k:db(abs(x[k][s]-target[s]).max())for k in ['A','B','C']}
            events.append(dict(id=ident,event=event,kind=kind,attenuationDb=scene['attenuationDb'],peakFullErrorDbfs=err,
                gainDb={label:err[old]-err[new]for label,old,new in pairs}))
def dist(values):
    values=np.asarray(values,dtype='float64');assert len(values)
    return dict(count=len(values),median=float(np.median(values)),p10=float(np.percentile(values,10)),minimum=float(values.min()),maximum=float(values.max()),
        improvedOverPoint2Db=int(np.sum(values>.2)),regressedOverPoint2Db=int(np.sum(values<-.2)))
summary={}
for pair,_,_ in pairs:
    d={}
    for level in [0,18]:
        pause=[r for r in pauses if r['attenuationDb']==level]
        clean=[r for r in rows if r['kind']=='control'and r['attenuationDb']==level]
        mix=[r for r in rows if r['kind']=='mixture'and r['attenuationDb']==level]
        speech_events=[r for r in events if r['kind']=='speech'and r['attenuationDb']==level]
        pause_events=[r for r in events if r['kind']=='pause'and r['attenuationDb']==level]
        material=[r for r in pause if r['peakDbfs']['A']>=-90]
        d[str(level)]=dict(pauseWindowPeakGainDb=dist([r['peakGainDb'][pair]for r in pause]),
            pauseWindowRmsGainDb=dist([r['rmsGainDb'][pair]for r in pause]),
            pauseAboveMinus90PeakGainDb=dist([r['peakGainDb'][pair]for r in material]),
            pauseSourceEventPeakGainDb=dist([r['gainDb'][pair]for r in pause_events]),
            speechSourceEventFullErrorPeakGainDb=dist([r['gainDb'][pair]for r in speech_events]),
            cleanWholeErrorGainDb=dist([r['speechErrorGainDb'][pair]for r in clean]),
            cleanWorstActive100msErrorGainDb=dist([r['worstActive100ms'][pair]['gainDb'][pair]for r in clean]),
            mixtureWholeErrorGainDb=dist([r['speechErrorGainDb'][pair]for r in mix]),
            cleanTargetProjectionChangeDb=dist([r['projectionGainDb'][pair]for r in clean]))
    summary[pair]=d
result=dict(summary=summary,scenes=len(rows),speakers=sorted({r['speaker']for r in rows}),
    rows=rows,pauses=pauses,sourceEvents=events,clean100msWindows=clean_windows,
    candidateFullExactPreviousCount=sum(r['candidateFullExactPreviouslyTestedOutput']for r in rows),
    planSha256=sha(root/'comparison-plan.json'),scoreScriptSha256=sha(Path(__file__)),
    boundary=plan['boundary']+' Full-error metrics are not isolated click suppression, intelligibility or subjective voice quality. All current outputs are before leveler/comfort noise.')
(root/'comparison-results.json').write_text(json.dumps(result,indent=2));print(json.dumps(dict(summary=summary,scenes=len(rows),speakers=result['speakers']),indent=2))
