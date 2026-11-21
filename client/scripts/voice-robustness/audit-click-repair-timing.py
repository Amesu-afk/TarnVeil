"""Explain failed short repair; separated targets only in diagnostic scoring."""
import hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
root=base/'voice-click-repair-timing-20261023';root.mkdir()
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
manifest=load(base/'voice-overlap-decoder-20261022/screen/cases.json')
quality=load(base/'voice-spectral-ar-repair-20261023/screen-results.json')
run=load(base/'voice-spectral-ar-repair-20261023/screen/detector-ar/run.json')
controls={r['id']:r for r in manifest['cases']if r['kind']=='control'}
rows=[]
def read(path):
    x,sr=sf.read(path,dtype='float64');assert sr==48000;return x
def db(x):return float(20*np.log10(max(float(x),1e-20)))
for event in quality['events']:
    scene=next(s for s in manifest['cases']if s['id']==event['id'])
    before=read(scene['baselineFile']);target=read(scene['target'])
    clean=controls['clean-'+scene['speaker']+'-a'+str(scene['attenuationDb'])]
    clean_processed=read(clean['baselineFile'])
    after=read(base/'voice-spectral-ar-repair-20261023/screen/detector-ar'/(scene['id']+'.wav'))
    noise=read(scene['noise']);prob=np.fromfile(base/'voice-spectral-click-detector-20261023/screen'/(scene['id']+'-probabilities.f32'),dtype='float32')
    center=event['event'];lo,hi=center-480,center+5760
    full=abs(before-target);paired=abs(before-clean_processed)
    full_at=int(np.argmax(full[lo:hi]))+lo;paired_at=int(np.argmax(paired[lo:hi]))+lo
    holes=next(r['repairHoles']for r in run['rows']if r['id']==scene['id'])
    rows.append(dict(id=scene['id'],sourcePeak=center,
        maximumDetectorProbabilityAroundSource=float(prob[center-48:center+480].max()),
        peakPairedImpactOffsetMs=(paired_at-center)/48,peakFullErrorOffsetMs=(full_at-center)/48,
        pairedImpactPeakRepaired=any(a<=paired_at<b for a,b in holes),fullErrorPeakRepaired=any(a<=full_at<b for a,b in holes),
        pairedImpactPeakDetectorProbability=float(prob[paired_at]),
        pairedImpactPeakDbfs=db(paired[paired_at]),rawNoisePeakDbfs=db(abs(noise[lo:hi]).max()),
        baselineCleanErrorAtFullPeakDbfs=db(abs(clean_processed[full_at]-target[full_at])),fullErrorAtPeakDbfs=db(full[full_at]),
        pairedImpactPeakGainDb=db(paired[lo:hi].max())-db(abs(after[lo:hi]-clean_processed[lo:hi]).max())))
summary=dict(events=len(rows),sourceRecognizedAtHalf=sum(r['maximumDetectorProbabilityAroundSource']>=.5 for r in rows),
    pairedPeaksAtProbabilityHalf=sum(r['pairedImpactPeakDetectorProbability']>=.5 for r in rows),
    pairedPeaksActuallyRepaired=sum(r['pairedImpactPeakRepaired']for r in rows),
    fullErrorPeaksActuallyRepaired=sum(r['fullErrorPeakRepaired']for r in rows),
    medianPairedPeakOffsetMs=float(np.median([r['peakPairedImpactOffsetMs']for r in rows])),
    medianPairedPeakGainDb=float(np.median([r['pairedImpactPeakGainDb']for r in rows])))
result=dict(summary=summary,rows=rows,qualityResultSha256=sha(base/'voice-spectral-ar-repair-20261023/screen-results.json'),
    scope='Dependent public diagnostic only. Separate clean output identifies the nonlinear effect of adding noise, including voice changes; not an isolated click waveform or available inference reference. No time shift fitted, thresholds changed, new processing or audio exported.')
(root/'results.json').write_text(json.dumps(result,indent=2));print(json.dumps(result,indent=2))
