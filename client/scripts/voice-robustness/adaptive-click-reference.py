"""Online noise-reference hypothesis, never a speaker identity model.

Only repeated short transients in confidently non-speech windows can activate
a dictionary entry. Subsequent repairs require both raw and enhanced matches.
"""
import numpy as np

PARAMETERS=dict(rate=48000,window=384,pre=48,hop=128,refractory=384,
                derivativePeakRms=6.,maxTemplates=16,rawCorrelation=.9,
                enhancedCorrelation=.8,minimumQuietObservations=3,
                independentObservationSpacing=3840,speechCooldown=48000,
                learnNnMaximum=.02,learnVadMaximum=.05,repairFraction=.8,
                alignmentSearchSamples=12,
                boundary='Offline bounded context prototype. No event/target/voice identity at inference. '
                         'Probability lookahead and extra buffered enhanced samples require realtime scheduling validation.')

def process(raw,enhanced,nn,vad):
    p=PARAMETERS;x=np.asarray(raw,dtype='float64');y=np.asarray(enhanced,dtype='float64')
    assert len(x)==len(y)
    result=y.copy();d=np.diff(x,n=2);cs=np.r_[0,np.cumsum(d*d)]
    templates=[];last=-10000;last_speech=-10**9;nn_seen=vad_seen=-1;events=[];learned=[]
    size,pre=p['window'],p['pre'];fade=np.ones(size);fade[:12]=np.linspace(0,1,12);fade[-12:]=np.linspace(1,0,12)
    for start in range(2400,len(x)-size-480,p['hop']):
        center=start+int(np.argmax(abs(d[start:start+128])))
        if center-last<p['refractory']:continue
        reference=np.sqrt((cs[start]-cs[start-2400])/2400)
        if abs(d[center])<max(1e-9,p['derivativePeakRms']*reference):continue
        lo=center-pre;hi=lo+size;last=center
        ni=min(len(nn)-1,(hi+480)//480);vi=min(len(vad)-1,hi//1536)
        for i in range(nn_seen+1,ni+1):
            if nn[i]>=.1:last_speech=max(last_speech,(i+1)*480)
        for i in range(vad_seen+1,vi+1):
            if vad[i]>=.5:last_speech=max(last_speech,(i+1)*1536)
        nn_seen=max(nn_seen,ni);vad_seen=max(vad_seen,vi)
        recent_nn=nn[max(0,(lo-480)//480):ni+1];recent_vad=vad[max(0,lo//1536):vi+1]
        quiet=bool(recent_nn and recent_vad and max(recent_nn)<p['learnNnMaximum'] and max(recent_vad)<p['learnVadMaximum'] and center-last_speech>=p['speechCooldown'])
        best=None
        if templates:
            offsets=np.arange(-12,13);windows=np.stack([d[lo+off:hi+off-2]for off in offsets]);energies=np.linalg.norm(windows,axis=1)
            for t in templates:
                score=(windows@t['derivative'])/(np.maximum(energies,1e-20)*t['norm'])
                index=int(np.argmax(score));value=float(score[index])
                if best is None or value>best[0]:best=(value,t,int(offsets[index]))
        if best and best[0]>=p['rawCorrelation']:
            corr,t,shift=best;at=lo+shift;end=at+size
            if quiet and center-t['lastObservation']>=p['independentObservationSpacing']:
                t['count']+=1;t['lastObservation']=center
            if t['count']<p['minimumQuietObservations']:continue
            sample=result[at:end];a=np.diff(sample,n=2);b=np.diff(t['enhanced'],n=2);an=np.linalg.norm(a);bn=np.linalg.norm(b)
            if an<1e-12 or bn<1e-12:continue
            enhanced_corr=float(a@b/(an*bn))
            if enhanced_corr<p['enhancedCorrelation']:continue
            scale=float(a@b/max(float(b@b),1e-24));correction=t['enhanced']*scale*fade*p['repairFraction'];candidate=sample-correction
            if np.max(abs(candidate))>np.max(abs(sample))*1.001 or float(candidate@candidate)>=float(sample@sample):continue
            result[at:end]=candidate;events.append(dict(centerSample=center,rawCorrelation=corr,enhancedCorrelation=enhanced_corr,quietObservations=t['count'],scale=scale))
        elif quiet:
            raw_part=x[lo:hi].copy();derivative=np.diff(raw_part,n=2);norm=np.linalg.norm(derivative)
            if norm<1e-12:continue
            if len(templates)>=p['maxTemplates']:
                # Replace only an unconfirmed candidate; confirmed noise references
                # are not evicted by a run of unrelated sharp speech sounds.
                available=[i for i,t in enumerate(templates)if t['count']<3]
                if not available:continue
                templates.pop(min(available,key=lambda i:templates[i]['lastObservation']))
            templates.append(dict(derivative=derivative,norm=norm,enhanced=y[lo:hi].copy(),count=1,lastObservation=center))
            learned.append(dict(centerSample=center,nnMaximum=float(max(recent_nn)),vadMaximum=float(max(recent_vad))))
    assert np.isfinite(result).all()
    return result.astype('float32'),dict(repairs=events,learned=learned,confirmedTemplates=sum(t['count']>=3 for t in templates),templates=len(templates))
