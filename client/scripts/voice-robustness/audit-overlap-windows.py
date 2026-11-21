"""Additional diagnostic windows, never a replacement for frozen quality gates."""
import hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-overlap-window-audit-20261022';root.mkdir()
db=lambda x:float(20*np.log10(max(float(x),1e-20)));rms=lambda x:float(np.sqrt(np.mean(x*x)))
stages=[(base/'voice-overlap-decoder-20261022','decoder400'),(base/'voice-overlap-general-20261022/run-v2','general2000')]
rows=[]
for folder,name in stages:
 manifest=json.loads((folder/'screen/cases.json').read_text());cases={c['id']:c for c in manifest['cases']};waves={}
 for c in cases.values():
  before,sr=sf.read(c['baselineFile'],dtype='float64');after,_=sf.read(folder/'screen'/name/(c['id']+'.wav'),dtype='float64');target,_=sf.read(c['target'],dtype='float64');assert sr==48000;waves[c['id']]=(before,after,target)
 for c in cases.values():
  if c['kind']!='mixture':continue
  a,b,s=waves[c['id']];ac,bc,_=waves[Path(c['target']).stem]
  for event in c['events']:
   lo,hi=event-480,event+5760
   if not(3.2*48000<lo<hi<6.8*48000):continue
   if rms(s[lo:hi])<10**((-42-c['attenuationDb'])/20):continue
   for milliseconds in [2,5,10,20,130]:
    if milliseconds==130:left,right=480,5760
    else:left=round(milliseconds*48/2);right=left
    sl=slice(event-left,event+right);impact_a=a[sl]-ac[sl];impact_b=b[sl]-bc[sl]
    rows.append(dict(stage=name,id=c['id'],sample=event,windowMs=milliseconds,
                     fullErrorPeakGainDb=db(np.max(abs(a[sl]-s[sl])))-db(np.max(abs(b[sl]-s[sl]))),
                     pairedImpactPeakGainDb=db(np.max(abs(impact_a)))-db(np.max(abs(impact_b))),
                     baselineVoiceOnlyErrorPeakDbfs=db(np.max(abs(ac[sl]-s[sl]))),
                     baselinePairedImpactPeakDbfs=db(np.max(abs(impact_a)))))
summaries=[]
for _,stage in stages:
 for window in [2,5,10,20,130]:
  group=[r for r in rows if r['stage']==stage and r['windowMs']==window]
  summaries.append(dict(stage=stage,windowMs=window,events=len(group),medianFullErrorPeakGainDb=float(np.median([r['fullErrorPeakGainDb']for r in group])),medianPairedImpactPeakGainDb=float(np.median([r['pairedImpactPeakGainDb']for r in group])),p10PairedImpactPeakGainDb=float(np.percentile([r['pairedImpactPeakGainDb']for r in group],10))))
result=dict(summaries=summaries,rows=rows,scriptSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),scope='Exploratory same event-center windows. Original130ms/clean-speech/pause gates retained and still failed. Paired differences include nonlinear speech changes, not a uniquely isolated click. No target-based inference, model selection or new audio processing.')
(root/'results.json').write_text(json.dumps(result,indent=2));print(json.dumps(summaries,indent=2))
