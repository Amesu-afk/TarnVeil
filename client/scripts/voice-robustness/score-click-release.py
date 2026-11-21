"""Score both discarded/experimental release rules against the same fixed model."""
import hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
repo=Path(__file__).resolve().parents[3];corpus=repo/'output/voice-quiet-click-repair-20261021/development/click';manifest=json.loads((corpus/'cases.json').read_text());sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();db=lambda v:float(20*np.log10(max(abs(float(v)),1e-20)));rms=lambda x:float(np.sqrt(np.mean(x*x)))
for name in ['voice-click-release-20261021','voice-click-release-v2-20261021']:
 root=repo/'output'/name;run=json.loads((root/'run.json').read_text());rows=[];pauses=[]
 for scene,record in zip(manifest['cases'],run['rows'],strict=True):
  ident=scene['id'];assert ident==record['id']and record['baselineExact']and sha(root/(ident+'.wav'))==record['sha256'];a,sr=sf.read(corpus/'quiet-repair1600'/(ident+'.wav'));b,srb=sf.read(root/(ident+'.wav'));target,srt=sf.read(scene['target']);assert sr==srb==srt==48000;sl=slice(144000,336000);gain=db(rms(a[sl]-target[sl]))-db(rms(b[sl]-target[sl]));rows.append({'id':ident,'kind':scene['kind'],'attenuationDb':scene['attenuationDb'],'heldSubframes':record['heldSubframes'],'wholeWaveExact':bool(np.array_equal(a,b)),'speechWaveExact':bool(np.array_equal(a[sl],b[sl])),'speechErrorGainDb':gain})
  if scene['kind']=='mixture':
   for start,end in [(1,3),(7.2,9)]:
    lo=round(start*48000);hi=round(end*48000);assert np.max(abs(target[lo:hi]))==0;before=db(np.max(abs(a[lo:hi])));after=db(np.max(abs(b[lo:hi])));pauses.append({'id':ident,'attenuationDb':scene['attenuationDb'],'start':start,'end':end,'beforePeakDbfs':before,'afterPeakDbfs':after,'gainDb':before-after})
 hard=next(r for r in pauses if r['id']=='p268-mouse0-a18'and r['start']==1);quiet_clean=[r for r in rows if r['kind']=='control'and r['attenuationDb']==18];quiet_mix=[r for r in rows if r['kind']=='mixture'and r['attenuationDb']==18];gate={'hardQuietGain':hard['gainDb']>=6,'quietCleanError':all(r['speechErrorGainDb']>=-.2 for r in quiet_clean),'quietMixtureError':all(r['speechErrorGainDb']>=-.2 for r in quiet_mix)};summary={'gate':gate,'passesGate':all(gate.values()),'hardQuietPause':hard,'cleanChangedCases':[r['id']for r in rows if r['kind']=='control'and not r['wholeWaveExact']],'heldSubframesTotal':sum(r['heldSubframes']for r in rows),'knownDevelopmentOnly':True};(root/'screen.json').write_text(json.dumps({'summary':summary,'rows':rows,'pauses':pauses,'scorerSha256':sha(Path(__file__)),'boundary':'Same shared NN inference, current guard in both branches. Rule needs phase/reset and physical tests before any possible integration. Source selection numeric gates unchanged, no reserve used.'},indent=2),encoding='utf-8');print(json.dumps({'name':name,**summary},indent=2))
