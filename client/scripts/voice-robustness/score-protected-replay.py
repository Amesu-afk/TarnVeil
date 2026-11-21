"""Replay clocks come from Worklet metadata; no target lag fitting."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('capture');a=p.parse_args();folder=Path(a.capture);root=Path(__file__).resolve().parents[3]
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
meta=load(folder/'chain-metadata.json');old=Path(meta['config']['oldCapture']);oldMeta=load(old/'chain-metadata.json');n=960000
assert meta['config']['oldMetadataSha256']==sha(old/'chain-metadata.json')
def read(p):
 x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
def rms(x):return float(np.sqrt(np.mean(x*x)))
def db(x):return float(20*np.log10(max(abs(float(x)),1e-12)))
target=read(old/'desired-target.wav')[:n];outputs={};clocks={}
for key,branch in [('baseline','baseline'),('protected','chain')]:
 details=meta[branch];delays={s['playbackDelaySamples']for s in details['history']if s.get('playbackDelaySamples',0)>0};assert len(delays)==1
 delay=delays.pop();offset=meta['sourceStartFrame']-meta['captureStartFrame']+delay+480;clocks[key]={'modelDelaySamples':delay,'cascadeDelaySamples':delay+480,'captureOffset':offset};outputs[key]=read(folder/(key+'.wav'))[offset:offset+n];assert len(outputs[key])==n
 sf.write(folder/(key+'-aligned.wav'),outputs[key],48000,subtype='FLOAT')
offset=oldMeta['chain']['stats']['playbackDelaySamples']+480;oldBaseline=read(old/'smartnet-chain.wav')[offset:offset+n]
windows=[]
for start,end in [(3,5.5),(6.5,9.5),(10.5,13.5),(14.5,16.5),(17.5,19.5)]:
 sl=slice(int(start*48000),int(end*48000));s=target[sl];row={'start':start,'end':end,'targetRms':rms(s)}
 for key,y in outputs.items():row[key]={'errorRms':rms(y[sl]-s),'gainDb':db(np.dot(s,y[sl])/max(np.dot(s,s),1e-24)) if rms(s)>1e-10 else None}
 row['errorGainDb']=db(row['baseline']['errorRms'])-db(row['protected']['errorRms']);windows.append(row)
offlinePath=root/'output/voice-quiet-20261019/ablation-final/default.wav';offline=read(offlinePath)
different=np.flatnonzero(outputs['baseline']!=oldBaseline)
result={'scorerSha256':sha(Path(__file__)),'metadataSha256':sha(folder/'chain-metadata.json'),'clocks':clocks,'baselineMatchesOldLiveExactly':bool(np.array_equal(outputs['baseline'],oldBaseline)),'baselineVsOldRms':rms(outputs['baseline']-oldBaseline),'baselineMatchesOldInEveryScoredWindow':all(np.array_equal(outputs['baseline'][int(w['start']*48000):int(w['end']*48000)],oldBaseline[int(w['start']*48000):int(w['end']*48000)])for w in windows),'oldBaselineDifferenceSamples':{'count':len(different),'first':int(different[0])if len(different)else None,'last':int(different[-1])if len(different)else None,'reason':'Replay input is cropped at20seconds and zero-padded. Original capture continued; the final synthesis edge is excluded from every scored window.'},'protectedMatchesOfflineExactly':bool(np.array_equal(outputs['protected'],offline)),'protectedVsOfflineRms':rms(outputs['protected']-offline),'windows':windows,'runtime':{k:meta[k]for k in ['baseline','chain']},'files':{p.name:sha(p)for p in folder.glob('*.wav')},'boundary':meta['boundary']}
(folder/'results.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps({k:result[k]for k in ['clocks','baselineMatchesOldLiveExactly','baselineVsOldRms','protectedMatchesOfflineExactly','protectedVsOfflineRms','windows']},indent=2))
