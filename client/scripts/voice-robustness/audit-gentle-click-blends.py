"""Bounded development check: can existing residuals trade a little effect for speech safety?"""
import hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-gentle-click-audit-20261023';root.mkdir()
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
plan=dict(strengths=[.1,.25,.5],sources=['voice-noise-component-post-20261023','voice-noise-component-tail-restricted-20261023'],
    operation='production + strength*(existing bounded experiment-production)',
    scope='Known16/21 development diagnostic, not model selection on a fresh holdout. Original voice/pauses gates retained. No new audio exported, no target in candidate transformation. Numeric small effects do not certify hearing benefit.')
(root/'plan-before-processing.json').write_text(json.dumps(plan,indent=2))
def read(p):
    x,sr=sf.read(p,dtype='float64');assert sr==48000;return x
def rms(x):return float(np.sqrt(np.mean(x*x)))
def db(x):return float(20*np.log10(max(float(x),1e-20)))
results=[]
for name in plan['sources']:
    source=base/name;manifest=load(source/'screen/cases.json');events=load(source/'screen-results.json')['events'];signals={}
    for scene in manifest['cases']:
        signals[scene['id']]=(read(scene['baselineFile']),read(source/'screen/component-post'/(scene['id']+'.wav')),read(scene['target']))
    for strength in plan['strengths']:
        transformed={k:a+strength*(b-a)for k,(a,b,s)in signals.items()};rows=[];gains=[];body=[]
        for scene in manifest['cases']:
            ident=scene['id'];a,b,s=signals[ident];y=transformed[ident];section=slice(144000,336000)
            worst=0
            for at in range(144000,336000,4800):
                w=slice(at,at+4800)
                if db(rms(s[w]))>-90:worst=min(worst,db(rms(a[w]-s[w]))-db(rms(y[w]-s[w])))
            rows.append(dict(id=ident,kind=scene['kind'],wholeSpeechErrorGainDb=db(rms(a[section]-s[section]))-db(rms(y[section]-s[section])),worstActive100msErrorGainDb=worst))
        for event in events:
            scene=next(s for s in manifest['cases']if s['id']==event['id']);ident=scene['id'];a,b,s=signals[ident];y=transformed[ident];section=slice(event['event']-480,event['event']+5760)
            clean='clean-'+scene['speaker']+'-a'+str(scene['attenuationDb']);ca=signals[clean][0];cy=transformed[clean]
            gains.append(db(abs(a[section]-s[section]).max())-db(abs(y[section]-s[section]).max()))
            body.append(db(rms((a-ca)[section]))-db(rms((y-cy)[section])))
        mixed=[r for r in rows if r['kind']=='mixture'];clean=[r for r in rows if r['kind']=='control']
        result=dict(source=name,strength=strength,medianFullErrorPeakGainDb=float(np.median(gains)),medianPairedEffectRmsGainDb=float(np.median(body)),
            worstMixed100msErrorGainDb=min(r['worstActive100msErrorGainDb']for r in mixed),worstMixedWholeErrorGainDb=min(r['wholeSpeechErrorGainDb']for r in mixed),
            cleanExact=all(np.array_equal(signals[r['id']][0],transformed[r['id']])for r in clean))
        results.append(result)
(root/'results.json').write_text(json.dumps(dict(results=results,planSha256=sha(root/'plan-before-processing.json'),noAudioGenerated=True),indent=2));print(json.dumps(results,indent=2))
