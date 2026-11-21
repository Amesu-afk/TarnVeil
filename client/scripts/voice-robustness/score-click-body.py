"""Whole-event energy/percentile review after a user rejected peak-only benefit."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
parser=argparse.ArgumentParser();parser.add_argument('--root',required=True);args=parser.parse_args();root=Path(args.root)
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
assert not(root/'body-results.json').exists()
protocol=dict(scriptSha256=sha(Path(__file__)),eventWindowBeforeSamples=480,eventWindowAfterSamples=5760,
    additionalResearchGoals=dict(medianPairedEffectRmsGainMinDb=3,medianPairedEffectP90GainMinDb=3,mixed100msErrorRegressionMaxDb=1),
    scope='Additional goals, not relaxed replacements for original peak/voice/pauses gates. Known21 source events, no parameter or audio selection. Paired noise-addition effect includes speech changes; neither metric certifies audibility.')
(root/'body-evaluation-before-scoring.json').write_text(json.dumps(protocol,indent=2))
quality=load(root/'screen-results.json');manifest=load(root/'screen/cases.json');scenes={s['id']:s for s in manifest['cases']};signals={}
def read(p):
    x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
def db(v):return float(20*np.log10(max(float(v),1e-20)))
def rms(x):return float(np.sqrt(np.mean(x*x)))
for scene in manifest['cases']:
    signals[scene['id']]=(read(scene['baselineFile']),read(root/'screen/component-post'/(scene['id']+'.wav')))
rows=[]
for event in quality['events']:
    scene=scenes[event['id']];clean='clean-'+scene['speaker']+'-a'+str(scene['attenuationDb']);a,b=signals[scene['id']];ca,cb=signals[clean]
    section=slice(event['event']-480,event['event']+5760);before=(a-ca)[section];after=(b-cb)[section]
    rows.append(dict(id=event['id'],event=event['event'],peakFullErrorGainDb=event['peakErrorGainDb'],
        pairedEffectRmsGainDb=db(rms(before))-db(rms(after)),
        pairedEffectP90GainDb=db(np.percentile(abs(before),90))-db(np.percentile(abs(after),90)),
        pairedEffectP99GainDb=db(np.percentile(abs(before),99))-db(np.percentile(abs(after),99)),
        beforeEffectRmsDbfs=db(rms(before)),afterEffectRmsDbfs=db(rms(after))))
mixtures=[r for r in quality['rows']if r['kind']=='mixture'];worst=min(mixtures,key=lambda r:r['worstActive100ms']['errorGainDb'])
summary=dict(events=len(rows),medianPairedEffectRmsGainDb=float(np.median([r['pairedEffectRmsGainDb']for r in rows])),
    medianPairedEffectP90GainDb=float(np.median([r['pairedEffectP90GainDb']for r in rows])),
    energyImprovedOverPoint2Db=sum(r['pairedEffectRmsGainDb']>.2 for r in rows),
    worstMixed100ms=dict(id=worst['id'],**worst['worstActive100ms']))
goals=dict(wholeEventEnergy=summary['medianPairedEffectRmsGainDb']>=3,
    amplitudeDistribution=summary['medianPairedEffectP90GainDb']>=3,
    mixedShortSpeech=worst['worstActive100ms']['errorGainDb']>=-1)
result=dict(summary=summary,additionalGoals=goals,originalGates=quality['gates'],eligibleForListening=quality['allPassed']and all(goals.values()),
    rows=rows,qualityResultSha256=sha(root/'screen-results.json'),scope=protocol['scope'])
(root/'body-results.json').write_text(json.dumps(result,indent=2));print(json.dumps(dict(summary=summary,goals=goals,eligibleForListening=result['eligibleForListening']),indent=2))
