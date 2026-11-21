"""Explain a selected numerical peak change after negative user listening feedback.

No new candidate, fitting, gain changes, audio exports or microphone capture.
"""
import datetime,hashlib,json,shutil
from pathlib import Path
import numpy as np
import soundfile as sf

base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
component=base/'voice-noise-component-post-20261023';root=base/'voice-component-listening-feedback-20261023';root.mkdir()
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8-sig'))
manifest=load(component/'screen/cases.json');scores=load(component/'screen-results.json');listening=load(component/'listening/manifest.json')
clip=next(r for r in listening['examples']if 'selected-overlap-win' in r['path'])
path=Path(clip['path']);assert sha(path)==clip['sha256']
event=max(scores['events'],key=lambda r:r['peakErrorGainDb']);assert event['id']==clip['id']
scene=next(r for r in manifest['cases']if r['id']==clip['id'])
clean=next(r for r in manifest['cases']if r['kind']=='control'and r['speaker']==scene['speaker']and r['attenuationDb']==scene['attenuationDb'])
def read(p):
    x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
def db(value):return float(20*np.log10(max(float(value),1e-20)))
def rms(x):return float(np.sqrt(np.mean(x*x)))
def change(a,b):return db(a)-db(b)
a=read(scene['baselineFile']);b=read(component/'screen/component-post'/(scene['id']+'.wav'));target=read(scene['target'])
clean_a=read(clean['baselineFile']);clean_b=read(component/'screen/component-post'/(clean['id']+'.wav'));assert np.array_equal(clean_a,clean_b)
effect_a=a-clean_a;effect_b=b-clean_b
audio=read(path);parts=[]
for entry in clip['sequence'][:2]:parts.append(audio[round(entry['start']*48000):round(entry['end']*48000)])
assert parts[0].shape==parts[1].shape
lo,hi=round(clip['sourceInterval'][0]*48000),round(clip['sourceInterval'][1]*48000)
def expected(wave):
    x=wave[lo:hi].copy()*clip['commonGain'];x[:240]*=np.linspace(0,1,240);x[-240:]*=np.linspace(1,0,240);return x
assert np.max(abs(parts[0]-expected(a)))<2**-23 and np.max(abs(parts[1]-expected(b)))<2**-23
full=dict(sourceDurationSeconds=(hi-lo)/48000,
    decodedBranchesExactlySame=bool(np.array_equal(parts[0],parts[1])),
    outputRmsChangeDb=change(rms(a[lo:hi]),rms(b[lo:hi])),outputPeakChangeDb=change(abs(a[lo:hi]).max(),abs(b[lo:hi]).max()),
    differenceRmsVsProductionDb=change(rms((a-b)[lo:hi]),rms(a[lo:hi])),
    changedSampleFraction=float(np.mean(a[lo:hi]!=b[lo:hi])),
    pairedNoiseAdditionEffectRmsChangeDb=change(rms(effect_a[lo:hi]),rms(effect_b[lo:hi])))
windows=[];center=event['event']
for before_ms,after_ms in [(1,1),(2.5,2.5),(5,5),(10,10),(10,40),(10,120)]:
    start,end=center-round(before_ms*48),center+round(after_ms*48);s=slice(start,end)
    ea,eb=effect_a[s],effect_b[s];fa,fb=a[s]-target[s],b[s]-target[s]
    windows.append(dict(beforeMs=before_ms,afterMs=after_ms,
        fullErrorPeakGainDb=change(abs(fa).max(),abs(fb).max()),fullErrorRmsGainDb=change(rms(fa),rms(fb)),
        pairedEffectPeakGainDb=change(abs(ea).max(),abs(eb).max()),pairedEffectRmsGainDb=change(rms(ea),rms(eb)),
        pairedEffectP90AmplitudeGainDb=change(np.percentile(abs(ea),90),np.percentile(abs(eb),90)),
        pairedEffectP99AmplitudeGainDb=change(np.percentile(abs(ea),99),np.percentile(abs(eb),99)),
        productionPairedEffectRmsDbfs=db(rms(ea)),experimentPairedEffectRmsDbfs=db(rms(eb)),
        targetRmsDbfs=db(rms(target[s])),correctionRmsDbfs=db(rms((a-b)[s]))))
record=dict(recordedAtUtc=datetime.datetime.now(datetime.timezone.utc).isoformat(),
    userFeedback='Выбранный улучшившийся эпизод там вообще нет разницы между продом и экспериментом',
    status='NO_AUDIBLE_IMPROVEMENT_REPORTED',audibleBenefitAccepted=False,
    examplePath=str(path),exampleSha256=sha(path),clip=clip,sourceEvent=event,
    fileRoutingChecked=True,pcm24QuantizationMaximumError=2**-23,
    excerpt=full,eventWindows=windows,baselineCleanAndExperimentalCleanPcmExact=True,
    originalMetricGatesRetained=True,modelPromoted=False,newAudioGenerated=False,newMicrophoneCapture=False,
    scope='Known public selected development clip. A/B audio routing and shared gain verified. Paired addition effect includes nonlinear speech changes, not a separated audible click source. Peak/RMS/percentile changes do not establish a hearing threshold or intelligibility. Human listening feedback takes precedence for audible acceptance.')
(root/'results.json').write_text(json.dumps(record,indent=2),encoding='utf-8')
print(json.dumps(dict(status=record['status'],fileRoutingChecked=True,excerpt=full,eventWindows=windows),indent=2))
