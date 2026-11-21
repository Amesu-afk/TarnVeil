"""Declared browser clocks only; evaluate matching saved public scene."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('capture');p.add_argument('--offline');a=p.parse_args();folder=Path(a.capture);sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'));meta=load(folder/'metadata.json');provenance=load(folder/'served-source.json');assert sha(folder/'served-source.json')==meta['provenanceSha256'];n=960000;offset=meta['sourceStartFrame']-meta['captureStartFrame'];assert offset>=0
def read(p):
 x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
def rms(x):return float(np.sqrt(np.mean(x*x)))
def db(x):return float(20*np.log10(max(abs(float(x)),1e-12)))
target=read(folder/'near-target.wav')[offset:offset+n];clocks={};outputs={};rawParity={}
for branch,name in [('baseline','smartnet-baseline'),('candidate','smartnet-candidate')]:
 values={s['playbackDelaySamples']for s in meta[branch]['history']if s.get('playbackDelaySamples',0)>0};assert len(values)==1;delay=values.pop()+480;clocks[branch]=delay;outputs[branch]=read(folder/(name+'.wav'))[offset+delay:offset+delay+n];assert len(outputs[branch])==n;sf.write(folder/(branch+'-aligned.wav'),outputs[branch],48000,subtype='FLOAT')
 if a.offline:
  path=Path(a.offline)/(meta['config']['id']+'--fast-'+('v12'if branch=='baseline'else'selectedDelay')+'.wav');expected=read(path);live=read(folder/(branch+'-fast.wav'))[offset+480:offset+480+n];rawParity[branch]={'matchesExactly':bool(np.array_equal(live,expected)),'differenceRms':rms(live-expected),'maxDifference':float(np.max(abs(live-expected))),'expectedSha256':sha(path)}
windows=[]
for start,end in [(3,5.5),(6.5,9.5),(10.5,11.8),(10.5,13.5),(14.5,16.5),(17.5,19.5)]:
 sl=slice(round(start*48000),round(end*48000));s=target[sl];row={'start':start,'end':end,'targetRms':rms(s)}
 for b,y in outputs.items():row[b]={'errorRms':rms(y[sl]-s),'rmsDbfs':db(rms(y[sl])),'peakDbfs':db(np.max(abs(y[sl]))),'voiceGainDb':db(np.dot(s,y[sl])/max(np.dot(s,s),1e-24))if rms(s)>1e-10 else None}
 row['fullErrorGainDb']=db(row['baseline']['errorRms'])-db(row['candidate']['errorRms']);windows.append(row)
result={'scorerSha256':sha(Path(__file__)),'metadataSha256':sha(folder/'metadata.json'),'clocks':clocks,'rawParityToOffline':rawParity,'runtime':{k:meta[k]for k in ['baseline','candidate']},'windows':windows,'files':{p.name:sha(p)for p in folder.glob('*.wav')},'boundary':meta['boundary']};(folder/'results.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps({k:result[k]for k in ['clocks','rawParityToOffline','windows']},indent=2))
