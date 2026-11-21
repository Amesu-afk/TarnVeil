"""Use recorded fixed playout clocks, not per-scene target correlation."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--capture',required=True);a=p.parse_args();folder=Path(a.capture)
load=lambda p:json.loads(p.read_text(encoding='utf-8'))
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
meta=load(folder/'chain-metadata.json');provenance=load(folder/'served-source.json');assert meta['provenanceSha256']==sha(folder/'served-source.json')
def read(name):
 x,sr=sf.read(folder/(name+'.wav'),dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
def rms(x):return float(np.sqrt(np.mean(x*x)))
def db(x):return float(20*np.log10(max(float(x),1e-12)))
def align(x,delay):
 y=np.zeros_like(x);y[:len(x)-delay]=x[delay:];return y
target=read('desired-target');raw=read('microphone-mix');fixed={};quality={}
for branch,name,extra in [('baseline','smartnet-baseline',480),('chain','smartnet-chain',480)]:
 data=meta[branch];values={r['playbackDelaySamples'] for r in data['history'] if r.get('playbackDelaySamples',0)>0};assert len(values)==1,('Nonconstant clock',branch,values)
 delay=values.pop()+extra;fixed[branch]=delay;quality[branch]={'failures':data['failures'],'stats':data['stats']};fixed[branch]=delay
y={branch:align(read(name),fixed[branch]) for branch,name in [('baseline','smartnet-baseline'),('chain','smartnet-chain')]}
windows=[]
for label,start,end in [('echo-only',3,5.5),('speech-early',6.5,9.5),('speech-after',10.5,13.5),('echo-only-late',14.5,16.5),('speech-late',17.5,19.5)]:
 sl=slice(int(start*48000),int(end*48000));s=target[sl];before=rms(raw[sl]-s);row={'label':label,'start':start,'end':end,'targetRms':rms(s),'rawErrorRms':before}
 for branch in y:
  error=rms(y[branch][sl]-s);gain=float(np.dot(s,y[branch][sl])/max(np.dot(s,s),1e-24)) if rms(s)>1e-10 else None
  row[branch]={'errorRms':error,'errorSnrDb':db(rms(s))-db(error) if rms(s)>1e-10 else None,'projectedGainDb':db(abs(gain)) if gain is not None else None,'improvementOverRawDb':db(before)-db(error) if before>1e-10 else None}
 row['deltaErrorSnrDb']=db(row['baseline']['errorRms'])-db(row['chain']['errorRms']);windows.append(row)
caller=[]
for start,end in [(3,5.5),(14.5,16.5)]:
 sl=slice(int(start*48000),int(end*48000));control=read('caller-target')[sl]
 if rms(control)>1e-5:continue
 x=read('caller-baseline')[sl];y2=read('caller-chain')[sl];caller.append({'start':start,'end':end,'controlRms':rms(control),'baselineRms':rms(x),'chainRms':rms(y2),'energyReductionDb':db(rms(x))-db(rms(y2))})
result={'metricSha256':sha(Path(__file__)),'provenanceSha256':sha(folder/'served-source.json'),'metadataSha256':sha(folder/'chain-metadata.json'),'files':{p.name:sha(p)for p in folder.glob('*.wav')},'declaredAlignmentSamples':fixed,'runtime':quality,'windows':windows,'callerSilentWindows':caller,'boundary':'Shipping baseline SmartNet and separately derived protected research factory/Worker/Worklet; same frozen model and existing quiet profile, SAME Fast-output on both branches. Source-aligned sender taps by recorded fixed playout delay plus480sample echo bridge only; no optimized alignment. Total error includes voice distortion and echo. Caller decoder clocks independent: only broad control-silent windows compared. Native AEC not on this synthetic mixture. Same-PC local RTP does not prove external-call behavior.'}
(folder/'chain-results.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps({k:result[k]for k in ['declaredAlignmentSamples','runtime','windows']},indent=2))
