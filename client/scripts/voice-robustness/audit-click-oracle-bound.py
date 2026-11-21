"""Unimplementable oracle bounds: distinguish representation from prediction limits."""
import hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');out=base/'voice-click-oracle-bound-20261023';out.mkdir()
manifest=json.loads((base/'voice-overlap-decoder-20261022/screen/cases.json').read_text());cases={r['id']:r for r in manifest['cases']};db=lambda x:float(20*np.log10(max(float(x),1e-20)));rms=lambda x:float(np.sqrt(np.mean(x*x)))
def read(path):
 x,sr=sf.read(path,dtype='float64');assert sr==48000;return x
def expanded_mask(noise,before,after):
 hits=np.flatnonzero(abs(noise)>.15*np.max(abs(noise)));diff=np.zeros(len(noise)+1,dtype='int32');lo=np.maximum(0,hits-before);hi=np.minimum(len(noise),hits+after+1);np.add.at(diff,lo,1);np.add.at(diff,hi,-1);return np.cumsum(diff[:-1])>0
rows=[]
for scene in manifest['cases']:
 if scene['kind']!='mixture':continue
 clean=cases[Path(scene['target']).stem];a=read(scene['baselineFile']);reference=read(clean['baselineFile']);target=read(scene['target']);raw=read(scene['input']);noise=read(scene['noise'])
 gain=np.ones(len(a));valid=abs(a)>1e-15;gain[valid]=np.clip(reference[valid]/a[valid],.25,1.75)
 coefficient=np.zeros(len(a));valid=abs(raw)>1e-15;coefficient[valid]=np.clip((reference[valid]-a[valid])/raw[valid],-.5,.5)
 modes={'all-speech':np.arange(len(a))>=0,'source-1ms-before-10ms-after':expanded_mask(noise,48,480),'source-10ms-before-20ms-after':expanded_mask(noise,480,960)}
 for name,mask in modes.items():
  for kind,candidate in [('sample-gain',a+(a*gain-a)*mask),('raw-residual',a+raw*coefficient*mask)]:
   for event in scene['events']:
    lo,hi=event-480,event+5760
    if not(3.2*48000<lo<hi<6.8*48000):continue
    sl=slice(lo,hi)
    if rms(target[sl])<10**((-42-scene['attenuationDb'])/20):continue
    rows.append(dict(id=scene['id'],event=event,kind=kind,oracleSupport=name,
                     fullErrorPeakGainDb=db(np.max(abs(a[sl]-target[sl])))-db(np.max(abs(candidate[sl]-target[sl]))),
                     pairedImpactPeakGainDb=db(np.max(abs(a[sl]-reference[sl])))-db(np.max(abs(candidate[sl]-reference[sl])))))
summary=[]
for mode in ['all-speech','source-1ms-before-10ms-after','source-10ms-before-20ms-after']:
 for kind in ['sample-gain','raw-residual']:
  group=[r for r in rows if r['kind']==kind and r['oracleSupport']==mode];summary.append(dict(kind=kind,oracleSupport=mode,events=len(group),medianFullErrorPeakGainDb=float(np.median([r['fullErrorPeakGainDb']for r in group])),medianPairedImpactPeakGainDb=float(np.median([r['pairedImpactPeakGainDb']for r in group])),p10PairedImpactPeakGainDb=float(np.percentile([r['pairedImpactPeakGainDb']for r in group],10))))
result=dict(summary=summary,events=rows,scriptSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),scope='UNIMPLEMENTABLE DIAGNOSTIC ORACLE. Uses the separately clean accepted-model output and known source noise to choose optimal bounded coefficients. Not an inference algorithm, trained candidate, listening improvement or device evidence. Measures representational opportunity only; clean references and source support are unavailable in real calls. Old quality gates for actual models unchanged. No audio examples exported to avoid confusing oracle output with a working denoiser.')
(out/'results.json').write_text(json.dumps(result,indent=2));print(json.dumps(summary,indent=2))
