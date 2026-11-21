"""Matched audio from the exact source-clock checked browser output, never normalized separately."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--root',required=True);a=p.parse_args();root=Path(a.root).resolve();load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();plan=load(root/'plan.json');score=load(root/'results.json');replay=load(root/'independent-replay/results.json');assert score['allModelHealthy']and score['allGateDeadlinesMet'];assert len(replay['rows'])==len(plan['cases'])and all(r['modelMaxDifference']==r['vadProbabilityMaxDifference']==0 and r['nnProbabilityMaxDifference']<1e-12 for r in replay['rows']);out=root/'listening';assert not out.exists();out.mkdir();signals={};source_hashes={}
def read(path):
 x,sr=sf.read(path,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
for scene in plan['cases']:
 folder=root/'captures'/scene['id'];metadata=load(folder/'metadata.json');row=next(r for r in score['rows']if r['id']==scene['id']);independent=next(r for r in replay['rows']if r['id']==scene['id']);assert row['metadataSha256']==independent['metadataSha256']==sha(folder/'metadata.json');start=metadata['sourceStartFrame']-metadata['captureStartFrame']+metadata['stats']['playbackDelaySamples'];signals[scene['id']]={key:read(folder/(key+'.wav'))[start:start+scene['samples']]for key in ['model','gated','full-A','full-B']};signals[scene['id']]['target']=read(Path(scene['target']));source_hashes[scene['id']]={key:sha(folder/(key+'.wav'))for key in ['model','gated','full-A','full-B']}
examples=[]
for ident,name,start,end,gain,stages in [
 ('razer-mic-12s','razer-full-output--AB',0,12,1,['full-A','full-B']),
 ('razer-mic-12s','razer-click-residual-boost32dB--AB',2,6,40,['model','gated']),
 ('razer-mic-12s','razer-click-full-output-boost32dB--AB',2,6,40,['full-A','full-B']),
 ('p268-mouse0-a18','public-hard-click-full-output-boost24dB--AB',1,3,16,['full-A','full-B']),
 ('clean-p231-a18','public-quiet-voice--ABC',3,7,16,['full-A','full-B','target']),
 ('p269-mouse1-a18','public-quiet-overlap--ABC',3,7,16,['full-A','full-B','target']),
 ('p275-mouse2-a18','reserve-mouse-full-output-boost24dB--AB',1,3,16,['full-A','full-B']),
 ('clean-p275-a18','reserve-quiet-clean-full-output--ABC',3,7,16,['full-A','full-B','target']),
 ('p274-mouse1-a18','reserve-quiet-overlap-full-output--ABC',3,7,16,['full-A','full-B','target']),
 ('clean-p273-a18','reserve-third-voice-full-output--ABC',3,7,16,['full-A','full-B','target']),
]:
 if ident not in signals:continue
 parts=[];timeline=[];clock=0
 for stage in stages:
  x=signals[ident][stage][round(start*48000):round(end*48000)].copy()*gain;assert np.max(abs(x))<1;x[:240]*=np.linspace(0,1,240);x[-240:]*=np.linspace(1,0,240)
  if parts:parts.append(np.zeros(28800));clock+=.6
  timeline.append({'stage':stage,'start':clock,'end':clock+end-start});parts.append(x);clock+=end-start
 path=out/(name+'.wav');y=np.concatenate(parts);sf.write(path,y,48000,subtype='PCM_24');assert np.max(abs(read(path)-y))<2**-23;examples.append({'id':ident,'path':str(path),'sha256':sha(path),'sourceInterval':[start,end],'commonGain':gain,'gainDb':float(20*np.log10(gain)),'sequence':timeline,'endpointFadeSamples':240})
record={'browserResultsSha256':sha(root/'results.json'),'independentReplaySha256':sha(root/'independent-replay/results.json'),'sourceHashes':source_hashes,'examples':examples,'boundary':'A listened repair1600 with original quiet guard; B same NN plus standard-threshold generic speech-protected pause attenuation. Same49ms source-clock browser graph for A/B. Full-output branches include current balanced levelers and same seeded reduced comfort floor(-12dB), whose gain timing follows branch audio. Residual diagnostic taps are before leveler/comfort and explicitly boosted32dB. No separate normalization, no target alignment or private training. Fresh saved-audio replay, not live mic/call/AEC certification.'};(out/'manifest.json').write_text(json.dumps(record,indent=2),encoding='utf-8');print(json.dumps({'examples':examples},indent=2))
