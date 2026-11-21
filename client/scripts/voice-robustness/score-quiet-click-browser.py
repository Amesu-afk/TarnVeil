"""Check actual Worklet clocks, frozen model identities, runtime health and full chain."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--root',default='output/voice-quiet-click-validation-20261021');a=p.parse_args()
repo=Path(__file__).resolve().parents[3];root=(repo/a.root).resolve()
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();rms=lambda x:float(np.sqrt(np.mean(x*x)));db=lambda x:float(20*np.log10(max(abs(float(x)),1e-20)))
def read(p):
 x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
plans=load(root/'browser-plans.json');rows=[];signals={};asset_sets=[]
for plan in plans:
 capture=Path(plan['output']);scene=plan['cases'][0];branch=plan['modelIdentity']['branch'];folder=capture/(scene+'--protect12-bounded-v1');m=load(folder/'metadata.json');offset=m['sourceStartFrame']-m['captureStartFrame'];fixture=read(Path(plan['corpus'])/m['scene']['input']);n=len(fixture)
 assert m['modelIdentity']==plan['modelIdentity'];assert sha(Path(plan['modelPath']))==plan['modelIdentity']['sha256']
 assert m['sourceStartFrame']-m['stats']['sourceOriginFrame']==96000 and offset>=0
 delays={h['playbackDelaySamples']for h in m['history']if h.get('playbackDelaySamples',0)>0};assert len(delays)==1;delay=delays.pop()
 raw=read(folder/'raw.wav')[offset:offset+n];target=read(folder/'target.wav')[offset:offset+n];model=read(folder/'model.wav')[offset+delay:offset+delay+n];full=read(folder/'full.wav')[offset+delay:offset+delay+n];assert len(model)==len(full)==n
 assert np.array_equal(raw,fixture)and np.array_equal(target,read(Path(plan['corpus'])/m['scene']['target']))
 replay=load(capture/'replay/run.json');record=next(r for r in replay['rows']if r['id']==m['id']);assert replay['modelSha256']==plan['modelIdentity']['sha256']and sha(folder/'raw.wav')==record['rawSha256']and sha(folder/'metadata.json')==record['metadataSha256'];expectedPath=capture/'replay'/record['file'];assert sha(expectedPath)==record['sha256'];expected=read(expectedPath)[offset:offset+n]
 served=load(capture/'served-source.json');assets={}
 for r in served['records']:
  if r.get('localModelOverride'):assert r['sha256']==plan['modelIdentity']['sha256']and sha(Path(r['source']))==r['sha256']
  elif 'path'in r:assert sha(capture/'public-assets'/r['path'].replace('/','_'))==r['sha256'];assets[r['path']]=r['sha256']
  elif 'harness'in r:assert r['sha256']==plan['harness'][r['harness']]
 asset_sets.append(assets)
 health={k:m['stats'][k]for k in ['underruns','lateBlocks','underrunSamples','bypassSamples']};healthy=all(v==0 for v in health.values())and not m['failures']
 if plan.get('comfortSeed')is not None:assert m['comfortSeed']==plan['comfortSeed']and len(m['comfortPcmSha256'])==64
 row={'id':scene+'--'+branch,'scene':scene,'branch':branch,'sourcePrefixSamples':96000,'rawAndTargetExact':True,'modelReplayExact':bool(np.array_equal(model,expected)),'modelReplayMax':float(np.max(abs(model-expected))),'delaySamples':delay,'health':health,'failures':m['failures'],'healthy':healthy,'levelerGainRange':[min(u['gain']for u in m['updates']),max(u['gain']for u in m['updates'])],'stats':m['stats'],'windows':[],'metadataSha256':sha(folder/'metadata.json'),'comfortPcmSha256':m.get('comfortPcmSha256')}
 for label,start,end in plan.get('windows',[['pause',1,3],['speech',3.2,6.8],['late-pause',7.25,9],['silence',9.5,10]]):
  sl=slice(round(start*48000),round(end*48000));s=target[sl];w={'label':label,'start':start,'end':end,'modelPeakDbfs':db(np.max(abs(model[sl]))),'fullPeakDbfs':db(np.max(abs(full[sl]))),'modelRmsDbfs':db(rms(model[sl])),'fullRmsDbfs':db(rms(full[sl]))}
  if not m['scene'].get('targetIsPlaceholder'):w.update({'modelErrorRmsDbfs':db(rms(model[sl]-s)),'fullErrorRmsDbfs':db(rms(full[sl]-s))})
  row['windows'].append(w)
 signals[(scene,branch)]={'raw':raw,'target':target,'model':model,'full':full};rows.append(row)
assert len(rows)==len(plans) and all(a==asset_sets[0]for a in asset_sets)
if all(p.get('comfortSeed')is not None for p in plans):assert len({r['comfortPcmSha256']for r in rows})==1
pairs=[]
for scene in sorted({p['cases'][0]for p in plans}):
 a=signals[(scene,'baseline')];b=signals[(scene,'candidate')];assert np.array_equal(a['raw'],b['raw'])and np.array_equal(a['target'],b['target'])
 pair={'scene':scene,'sameInputAndFullModelPrefix':True,'events':[]}
 metadata=load(Path(next(p['output']for p in plans if p['cases']==[scene]))/(scene+'--protect12-bounded-v1')/'metadata.json')
 for at in metadata['scene']['events']:
  lo=max(0,at-480);hi=min(n,at+5760)
  if 'noiseOnlyIntervals'in metadata['scene']:
   if not any(lo>=round(start*48000)and hi<=round(end*48000)for start,end in metadata['scene']['noiseOnlyIntervals']):continue
   kind='pause'
  else:
   if lo>=48000 and hi<144000 or lo>348000 and hi<432000:kind='pause'
   elif lo>153600 and hi<326400:kind='speech'
   else:continue
  sl=slice(lo,hi);s=a['target'][sl];item={'sample':at,'kind':kind}
  for stage in ['model','full']:
   before=np.max(abs(a[stage][sl]-s));after=np.max(abs(b[stage][sl]-s));item[stage]={'beforePeakDbfs':db(before),'afterPeakDbfs':db(after),'peakErrorGainDb':db(before)-db(after)}
  pair['events'].append(item)
 pairs.append(pair)
result={'rows':rows,'pairs':pairs,'publicAssetHashes':asset_sets[0],'allHealthy':all(r['healthy']for r in rows),'allExactReplay':all(r['modelReplayExact']for r in rows),'boundary':'Fresh browser process per branch and scene, caller RESET, same full96000 zero prefix and identical input. NN replay checked independently. Full stage includes actual leveler/comfort; any fixed comfort seed controls its waveform only, not model-dependent gain timing. Optional zero target placeholders do not provide a clean speech reference. This replay itself uses no microphone, native AEC, RTP or codec and makes no live-call/production-update claim.'}
(root/'browser-results.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps({'allHealthy':result['allHealthy'],'allExactReplay':result['allExactReplay'],'rows':[{k:r[k]for k in ['id','modelReplayExact','modelReplayMax','health','delaySamples','levelerGainRange','windows']}for r in rows]},indent=2))
