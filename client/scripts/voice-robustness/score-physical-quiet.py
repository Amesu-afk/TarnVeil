"""Physical capture: clocks and broad energy, never pretend microphone is clean speech."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('capture');a=p.parse_args();folder=Path(a.capture);meta=json.loads((folder/'chain-metadata.json').read_text(encoding='utf-8'))
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
def read(name):
 x,sr=sf.read(folder/(name+'.wav'),dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
def rms(x):return float(np.sqrt(np.mean(x*x)))
def db(x):return float(20*np.log10(max(abs(float(x)),1e-12)))
def slice_seconds(x,start,end):
 at=meta['renderStartFrame']-meta['captureStartFrame'];return x[at+int(start*48000):at+int(end*48000)]
signals={n:read(n)for n in ['capture-aec-off','capture-aec-on','fast','baseline','protected','render','removed']};assert len(set(map(len,signals.values())))==1
clocks={}
for key,branch in [('baseline','baseline'),('protected','chain')]:
 values={s['playbackDelaySamples']for s in meta[branch]['history']if s.get('playbackDelaySamples',0)>0};assert len(values)==1;delay=values.pop()+480;clocks[key]=delay;y=np.zeros_like(signals[key]);y[:-delay]=signals[key][delay:];signals[key+'-aligned']=y
windows=[]
for label,start,end in [('far-only',.6,3.7),('read-overlap',4.5,8.5),('read-after-render',9.5,11.8),('quiet-end',12.5,14.7)]:
 row={'label':label,'start':start,'end':end,'rmsDbfs':{key:db(rms(slice_seconds(x,start,end)))for key,x in signals.items()}}
 b=slice_seconds(signals['baseline-aligned'],start,end);y=slice_seconds(signals['protected-aligned'],start,end);row['protectedVsBaselineRms']=rms(y-b);row['protectedVsBaselineBitExact']=bool(np.array_equal(b,y));windows.append(row)
# Search capture delay for diagnostic correlation only. This is not target
# alignment or an ERLE score; streams may share device/OS processing.
far={};reference=slice_seconds(signals['render'],.6,3.7)[::6];reference=reference-np.mean(reference);limit=4000
for key in ['capture-aec-off','capture-aec-on']:
 x=slice_seconds(signals[key],.6,3.7)[::6];x=x-np.mean(x);size=1<<(len(x)+len(reference)-1).bit_length();corr=np.fft.irfft(np.fft.rfft(x,size)*np.conj(np.fft.rfft(reference,size)),size);score=corr[:limit+1]/max(np.linalg.norm(x)*np.linalg.norm(reference),1e-24);lag=int(np.argmax(abs(score)));far[key]={'maxAbsoluteNormalizedCorrelation':float(abs(score[lag])),'diagnosticLagMs':lag/8,'farWindowRmsDbfs':db(rms(x))}
off=far['capture-aec-off'];channelMismatch=meta['tracks'][0]['settings'].get('channelCount')!=meta['tracks'][1]['settings'].get('channelCount')
measurable=off['maxAbsoluteNormalizedCorrelation']>=.3 and off['farWindowRmsDbfs']>-75
result={'scorerSha256':sha(Path(__file__)),'metadataSha256':sha(folder/'chain-metadata.json'),'files':{p.name:sha(p)for p in folder.glob('*.wav')},'route':{'input':meta['inputLabel'],'output':meta['outputLabel'],'outputSinkVerified':meta['outputSinkVerified']},'nativeSettings':[{k:t['settings'].get(k)for k in ['echoCancellation','noiseSuppression','autoGainControl','sampleRate','channelCount']}for t in meta['tracks']],'clocks':clocks,'runtime':{k:{'stats':meta[k]['stats'],'failures':meta[k]['failures']}for k in ['baseline','chain']},'filterStats':meta['filterStats'],'protectedMatchesBaselineWholeCapture':bool(np.array_equal(signals['baseline'],signals['protected'])),'removedReferenceRms':rms(signals['removed']),'farOnlyDiagnostic':far,'coherentFarLeakMeasurable':measurable,'channelCountMismatch':channelMismatch,'cancellationEfficacyEstablished':False,'windows':windows,'boundary':'Real physical capture and exact Razer output route verified. No clean target or auditory intelligibility score. Off/on streams are concurrent and may share OS processing. Off track is stereo and first-channel tap differs from mono on-track: no controlled native-AEC A/B or ERLE claim. Headphone echo must be measurable before acoustic efficacy can be judged. Personal recording is not used for tuning.'}
(folder/'results.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
# Listening files stay beside the private recording. Common gain only.
out=folder/'listening';out.mkdir(exist_ok=True);clips={n:slice_seconds(signals[n],4,12)for n in ['baseline-aligned','protected-aligned','capture-aec-on']};gain=min(1,.9/max(np.max(abs(x))for x in clips.values()))
for n,x in clips.items():sf.write(out/(n+'.wav'),x*gain,48000,subtype='PCM_24')
(out/'examples.json').write_text(json.dumps({'startSeconds':4,'endSeconds':12,'commonGain':float(gain),'files':{p.name:sha(p)for p in out.glob('*.wav')},'boundary':'Private physical near speech. Raw AEC-on includes noise; it is not a clean reference. A/B use declared clocks and one shared gain.'},indent=2),encoding='utf-8')
print(json.dumps({k:result[k]for k in ['route','nativeSettings','clocks','protectedMatchesBaselineWholeCapture','removedReferenceRms','farOnlyDiagnostic','coherentFarLeakMeasurable','channelCountMismatch','cancellationEfficacyEstablished']},ensure_ascii=False,indent=2))
