import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('baseline');p.add_argument('candidate');p.add_argument('--offline',required=True);p.add_argument('--output',required=True);a=p.parse_args();sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
def read(p):
 x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
def rms(x):return float(np.sqrt(np.mean(x*x)))
def db(x):return float(20*np.log10(max(abs(float(x)),1e-12)))
data={};ys={};n=960000;fixtureHashes=[]
for branch,path in [('baseline',a.baseline),('candidate',a.candidate)]:
 folder=Path(path);m=load(folder/'metadata.json');served=load(folder/'served-source.json');assert m['config']['branch']==branch and m['provenanceSha256']==sha(folder/'served-source.json');fixtureHashes.append([f['sha256']for f in served['fixtures']]);offset=m['sourceStartFrame']-m['captureStartFrame'];assert offset>=0
 delays={s['playbackDelaySamples']for s in m['history']if s.get('playbackDelaySamples',0)>0};assert len(delays)==1;delay=delays.pop()+480;ys[branch]=read(folder/'smartnet.wav')[offset+delay:offset+delay+n];assert len(ys[branch])==n
 fast=read(folder/'fast.wav')[offset+480:offset+480+n];expectedPath=Path(a.offline)/(m['config']['id']+'--fast-'+('v12'if branch=='baseline'else'selectedDelay')+'.wav');expected=read(expectedPath);sf.write(folder/'aligned.wav',ys[branch],48000,subtype='FLOAT');data[branch]={'metadataSha256':sha(folder/'metadata.json'),'delaySamples':delay,'failures':m['failures'],'stats':m['stats'],'rawFastMatchesExactly':bool(np.array_equal(fast,expected)),'rawFastDifferenceRms':rms(fast-expected),'files':{f.name:sha(f)for f in folder.glob('*.wav')}}
 target=read(folder/'near-target.wav')[offset:offset+n]
assert fixtureHashes[0]==fixtureHashes[1];windows=[]
for start,end in [(3,5.5),(6.5,9.5),(10.5,11.8),(10.5,13.5),(14.5,16.5),(17.5,19.5)]:
 sl=slice(round(start*48000),round(end*48000));s=target[sl];w={'start':start,'end':end,'targetRms':rms(s)}
 for b,y in ys.items():w[b]={'errorRms':rms(y[sl]-s),'peakDbfs':db(np.max(abs(y[sl]))),'voiceGainDb':db(np.dot(s,y[sl])/max(np.dot(s,s),1e-24))if rms(s)>1e-10 else None}
 w['errorGainDb']=db(w['baseline']['errorRms'])-db(w['candidate']['errorRms']);windows.append(w)
out=Path(a.output);out.mkdir(parents=True,exist_ok=True);r={'scorerSha256':sha(Path(__file__)),'branches':data,'fixtureHashes':fixtureHashes[0],'windows':windows,'boundary':'Separate serial live browser runs on identical public stimuli, exact recorded clocks. No target alignment search; no physical microphone or external-call proof.'};(out/'results.json').write_text(json.dumps(r,indent=2),encoding='utf-8');print(json.dumps({'branches':{b:{k:v for k,v in d.items()if k!='files'}for b,d in data.items()},'windows':windows},indent=2))
