"""Score echo cancellation separately from desired speech, and click sensitivity."""
import argparse,json,hashlib
from pathlib import Path
import numpy as np
import soundfile as sf

p=argparse.ArgumentParser(description=__doc__);p.add_argument('--output',required=True);p.add_argument('--kind',choices=['echo','click'],required=True);p.add_argument('--echo-mode',default='aec3');p.add_argument('--click-model',default='smartnet-balanced-candidate');a=p.parse_args()
base=Path(a.output).resolve()/a.kind;manifest=json.loads((base/'cases.json').read_text('utf-8'))
metric_hash=hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
def read(path):
    x,sr=sf.read(path,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
def rms(x):return float(np.sqrt(np.mean(x*x)))
def db(x):return float(20*np.log10(max(float(x),1e-12)))
def ratio(x,y):return db(x)-db(y)
def dist(v):
    v=[float(x) for x in v if x is not None]
    return {'count':len(v),'min':min(v) if v else None,'median':float(np.median(v)) if v else None,'max':max(v) if v else None}
def fidelity(y,s):
    scale=float(np.dot(y,s)/max(np.dot(s,s),1e-24))
    return {'gainDb':db(abs(scale)),'energyGainDb':ratio(rms(y),rms(s)),'siSdrDb':ratio(rms(s*scale),rms(y-s*scale)),'errorSnrDb':ratio(rms(s),rms(y-s))}
def best_delay(y,x):
    n=1<<(len(y)+len(x)-1).bit_length()
    corr=np.fft.irfft(np.fft.rfft(y,n)*np.conj(np.fft.rfft(x,n)),n)
    lags=np.arange(-960,961);return int(lags[np.argmax(corr[lags%n])])
def align(y,lag):
    z=np.zeros_like(y)
    if lag==0:z[:]=y
    elif lag>0:z[:len(y)-lag]=y[lag:]
    else:z[-lag:]=y[:len(y)+lag]
    return z
def validate_run(folder,run):
    if hashlib.sha256((base/'cases.json').read_bytes()).hexdigest()!=run['corpusSha256']:raise ValueError('Changed corpus')
    expected={c['id'] for c in manifest['cases']}
    if len(run['rows'])!=len(expected) or {r['id'] for r in run['rows']}!=expected:raise ValueError('Incomplete/mixed run')
    for row in run['rows']:
        if hashlib.sha256((folder/(row['id']+'.wav')).read_bytes()).hexdigest()!=row['sha256']:raise ValueError('Changed/mixed output: '+row['id'])
        scene=next(c for c in manifest['cases'] if c['id']==row['id'])
        for key,field in [('inputSha256','input'),('referenceSha256','reference')]:
            if key in row and hashlib.sha256((base/scene[field]).read_bytes()).hexdigest()!=row[key]:raise ValueError('Changed source: '+row['id'])
if a.kind=='echo':
    mode=a.echo_mode
    if not mode.replace('-','').replace('_','').isalnum():raise ValueError('Invalid mode')
    run=json.loads((base/mode/'run.json').read_text('utf-8'));validate_run(base/mode,run)
    if len(run['rows'])!=len(manifest['cases']):raise ValueError('Incomplete echo run')
    calibration=[best_delay(read(base/mode/(c['id']+'.wav')),read(base/c['target'])) for c in manifest['cases'] if c['condition'] in ['no-echo','opus-no-echo']]
    # The filterbank's phase response moves the correlation maximum by a few
    # samples between voices. Use ONE median lag, never optimize echo cases.
    if max(calibration)-min(calibration)>48:raise ValueError(f'No stable delay within 1ms: {calibration}')
    lag=run.get('dryDelaySamples')
    if lag is None:lag=int(np.median(calibration))
    rows=[]
    for c in manifest['cases']:
        y=align(read(base/mode/(c['id']+'.wav')),lag);s=read(base/c['target']);x=read(base/c['input']);e=read(base/c['echo'])
        speech=slice(int(6.5*48000),int(13.5*48000))
        mask=np.zeros(len(x),dtype=bool)
        for start,end in [(3,5.5),(15,16.5)]:
            lo,hi=int(start*48000),int(end*48000)
            # Cold double-talk cases contain desired speech in the first window.
            # Never count its suppression as echo cancellation.
            if np.max(abs(s[lo:hi]))<1e-9:mask[lo:hi]=True
        erle=ratio(rms(e[mask]),rms(y[mask])) if c['condition'] not in ['no-echo','opus-no-echo'] else None
        quality=fidelity(y[speech],s[speech]);before=fidelity(x[speech],s[speech])
        windows={}
        for label,start,end in [('early',.5,5.5),('before-change',6.5,9.5),('after-change',10.5,13.5),('late',17.5,19.5)]:
            sl=slice(int(start*48000),int(end*48000))
            if rms(s[sl])<1e-10:continue
            old_error=rms(x[sl]-s[sl]);new_error=rms(y[sl]-s[sl])
            windows[label]={'errorSnrDb':ratio(rms(s[sl]),new_error),'beforeErrorSnrDb':ratio(rms(s[sl]),old_error),'improvementDb':ratio(old_error,new_error) if old_error>1e-10 else None,'errorRms':new_error}
        rows.append({'id':c['id'],'condition':c['condition'],'referenceSpeaker':c['referenceSpeaker'],'desiredSpeaker':c['desiredSpeaker'],'echoOnlyErleDb':erle,'doubleTalk':quality,'beforeDoubleTalk':before,'doubleTalkErrorSnrImprovementDb':None if c['condition'] in ['no-echo','opus-no-echo'] else quality['errorSnrDb']-before['errorSnrDb'],'windows':windows})
    conditions={condition:{'echoOnlyErleDb':dist([r['echoOnlyErleDb'] for r in rows if r['condition']==condition]),'desiredSpeechGainDb':dist([r['doubleTalk']['gainDb'] for r in rows if r['condition']==condition]),'speechEnergyGainDb':dist([r['doubleTalk']['energyGainDb'] for r in rows if r['condition']==condition]),'doubleTalkErrorSnrImprovementDb':dist([r['doubleTalkErrorSnrImprovementDb'] for r in rows if r['condition']==condition])} for condition in sorted(set(r['condition'] for r in rows))}
    result={'engine':run['engine'],'metricSourceSha256':metric_hash,'controlCorrelationDelaySamples':calibration,'fixedOutputDelaySamples':lag,'delaySource':'frozen engine profile' if run.get('dryDelaySamples') is not None else 'median of no-echo baseline controls','conditions':conditions,'rows':rows,'boundary':'One fixed output delay for all cases. Gated runs use the preselected engine-profile delay, including the additional-voice split. ERLE uses only declared windows that contain no desired speech. Double-talk error includes residual echo AND desired-speech distortion; projected gain alone is not perceptual quality. Synthetic scenes; codec corpus uses real offline Opus passes. No live-call or long-session validation.'}
    (base/(mode+'-results.json')).write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps({'mode':mode,'delay':lag,'conditions':conditions},indent=2))
else:
    if not a.click_model.replace('-','').replace('_','').isalnum():raise ValueError('Invalid model name')
    models=['smartnet-v54-psa',a.click_model];by_model={}
    for model in models:
        run=json.loads((base/model/'run.json').read_text('utf-8'))
        validate_run(base/model,run)
        if len(run['rows'])!=len(manifest['cases']):raise ValueError('Incomplete click run')
        rows=[]
        for c in manifest['cases']:
            y=read(base/model/(c['id']+'.wav'));s=read(base/c['target']);x=read(base/c['input'])
            if c['kind']=='control':
                q=fidelity(y[3*48000:7*48000],s[3*48000:7*48000]);rows.append({'id':c['id'],'kind':'control','speaker':c['speaker'],'attenuationDb':c['attenuationDb'],**q});continue
            n=read(base/c['noise']);control=read(base/model/(Path(c['target']).stem+'.wav'));sensitivity=y-control
            pause=[];overlap=[];event_error=[];event_rms=[]
            for event in c['events']:
                lo=max(0,event-480);hi=min(len(x),event+5760)
                if (lo>=48000 and hi<3*48000) or (lo>int(7.25*48000) and hi<9*48000):pause.append(ratio(max(abs(n[lo:hi])),max(abs(y[lo:hi]))))
                elif lo>int(3.2*48000) and hi<int(6.8*48000) and rms(s[lo:hi])>10**(-42/20)*10**(-c['attenuationDb']/20):
                    overlap.append(ratio(max(abs(n[lo:hi])),max(abs(sensitivity[lo:hi]))))
                    event_error.append(ratio(max(abs(n[lo:hi])),max(abs(y[lo:hi]-s[lo:hi]))))
                    event_rms.append(ratio(rms(n[lo:hi]),rms(y[lo:hi]-s[lo:hi])))
            q=fidelity(y[3*48000:7*48000],s[3*48000:7*48000]);rows.append({'id':c['id'],'kind':'mixture','speaker':c['speaker'],'attenuationDb':c['attenuationDb'],'source':c['noiseSource'],'pausePeakReductionDb':dist(pause),'speechImpactPeakReductionDb':dist(overlap),'eventErrorPeakReductionDb':dist(event_error),'eventErrorRmsReductionDb':dist(event_rms),**q})
        by_model[model]={'rows':rows,'modelSha256':run.get('modelSha256'),'pipelineRunSha256':hashlib.sha256((base/model/'run.json').read_bytes()).hexdigest(),'corpusSha256':run['corpusSha256']}
    if len(set(m['corpusSha256'] for m in by_model.values()))!=1:raise ValueError('Compared different corpora')
    b=by_model[models[0]]['rows'];c=by_model[models[1]]['rows'];comparisons=[]
    for before,after in zip(b,c):
        assert before['id']==after['id']
        row={'id':before['id'],'kind':before['kind'],'attenuationDb':before['attenuationDb'],'siSdrDeltaDb':after['siSdrDb']-before['siSdrDb'],'gainDeviationDeltaDb':abs(after['gainDb'])-abs(before['gainDb'])}
        if row['kind']=='mixture':
            for key in ['pausePeakReductionDb','speechImpactPeakReductionDb','eventErrorPeakReductionDb','eventErrorRmsReductionDb']:
                left=before[key]['median'];right=after[key]['median'];row[key+'Delta']=None if left is None or right is None else right-left
        comparisons.append(row)
    summary={}
    for level in [0,18]:
        group=[r for r in comparisons if r['attenuationDb']==level];mix=[r for r in group if r['kind']=='mixture']
        summary[str(level)]={'scenes':len(group),'siSdrDeltaDb':dist([r['siSdrDeltaDb'] for r in group]),'pauseMedianDeltaDb':dist([r['pausePeakReductionDbDelta'] for r in mix]),'speechImpactMedianDeltaDb':dist([r['speechImpactPeakReductionDbDelta'] for r in mix]),'eventTotalErrorPeakMedianDeltaDb':dist([r['eventErrorPeakReductionDbDelta'] for r in mix]),'eventTotalErrorRmsMedianDeltaDb':dist([r['eventErrorRmsReductionDbDelta'] for r in mix]),'siSdrRegressionsOver0_2Db':sum(r['siSdrDeltaDb']<-.2 for r in group),'pauseRegressionsOver0_2Db':sum(r['pausePeakReductionDbDelta'] is not None and r['pausePeakReductionDbDelta']<-.2 for r in mix)}
    result={'models':by_model,'metricSourceSha256':metric_hash,'comparison':comparisons,'summary':summary,'boundary':'Same current production STFT/WASM and protect12-bounded-v1 for both models; 304-sample alignment. Impact is f(s+n)-f(s), not separated noise. Event total error is output minus clean target, including speech distortion. Original training exposure is unknown. No automatic promotion.'}
    filename='results.json' if a.click_model=='smartnet-balanced-candidate' else 'results-'+a.click_model+'.json'
    (base/filename).write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(summary,indent=2))
