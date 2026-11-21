import hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
repo=Path(__file__).resolve().parents[3];root=repo/'output/voice-pipeline-audit-20261021';captures=repo/'output/playwright/public-voice-audit-v3-20261021';corpus=repo/'output/voice-robustness-20261018/click-holdout/click'
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();rms=lambda x:float(np.sqrt(np.mean(x*x)));db=lambda x:float(20*np.log10(max(abs(float(x)),1e-20)))
def read(p):
 x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
rows=[];signals={}
for folder in sorted(captures.glob('p231-*')):
 m=load(folder/'metadata.json');offset=m['sourceStartFrame']-m['captureStartFrame'];assert offset>=0
 assert m['stats']['sourceOriginFrame']<=m['captureStartFrame']
 delays={h['playbackDelaySamples']for h in m['history']if h.get('playbackDelaySamples',0)>0};assert len(delays)==1;delay=delays.pop();n=480000
 raw=read(folder/'raw.wav')[offset:offset+n];target=read(folder/'target.wav')[offset:offset+n];model=read(folder/'model.wav')[offset+delay:offset+delay+n];full=read(folder/'full.wav')[offset+delay:offset+delay+n];assert len(model)==len(full)==n
 fixture=read(corpus/m['scene']['input']);replay=load(root/'replay-v3/run.json');record=next(r for r in replay['rows']if r['id']==m['id']);assert sha(root/'replay-v3'/record['file'])==record['sha256']and sha(folder/'raw.wav')==record['rawSha256'];expected=read(root/'replay-v3'/record['file'])[offset:offset+n]
 assert np.array_equal(raw,fixture)
 row={'id':m['id'],'profile':m['profile'],'attenuationDb':m['scene']['attenuationDb'],'silentPrefixSamples':offset,'rawMatchesFixtureExactly':True,'modelMatchesPhasePreservingReplayExactly':bool(np.array_equal(model,expected)),'modelDifferenceRms':rms(model-expected),'modelDifferenceMax':float(np.max(abs(model-expected))),'delaySamples':delay,'stats':m['stats'],'failures':m['failures'],'windows':[],'levelerGainRange':[min(u['gain']for u in m['updates']),max(u['gain']for u in m['updates'])],'files':{p.name:sha(p)for p in folder.glob('*.wav')},'metadataSha256':sha(folder/'metadata.json')}
 for label,start,end in [('initial-silence',.4,.9),('pause',1,3),('speech',3.2,6.8),('late-pause',7.25,9),('tail',9.5,10)]:
  sl=slice(round(start*48000),round(end*48000));s=target[sl];x=raw[sl];y=model[sl];f=full[sl];row['windows'].append({'label':label,'start':start,'end':end,'targetRmsDbfs':db(rms(s)),'rawPeakDbfs':db(np.max(abs(x))),'rawRmsDbfs':db(rms(x)),'modelPeakDbfs':db(np.max(abs(y))),'modelRmsDbfs':db(rms(y)),'fullPeakDbfs':db(np.max(abs(f))),'fullRmsDbfs':db(rms(f)),'modelPeakReductionDb':db(np.max(abs(x)))-db(np.max(abs(y))),'modelRmsReductionDb':db(rms(x))-db(rms(y)),'fullVsModelRmsDb':db(rms(f))-db(rms(y)),'modelErrorRms':rms(y-s),'fullErrorRms':rms(f-s)})
 rows.append(row);signals[(m['scene']['attenuationDb'],m['profile'])]={'model':model,'full':full,'raw':raw}
assert len(rows)==3
on=signals[(18,'protect12-bounded-v1')];off=signals[(18,'off')];normal=signals[(0,'protect12-bounded-v1')]
quiet_delta={'wholeModelExact':bool(np.array_equal(on['model'],off['model'])),'modelDifferenceMax':float(np.max(abs(on['model']-off['model']))),'pauseDifferenceRms':rms(on['model'][48000:144000]-off['model'][48000:144000]),'rawQuietVersusScaledNormalDifferenceMax':float(np.max(abs(on['raw']-normal['raw']*10**(-18/20))))}
served=load(captures/'served-source.json')
for r in served['records']:
 if 'path'in r:assert sha(captures/'public-assets'/r['path'].replace('/','_'))==r['sha256']
public_model=next(r for r in served['records']if r.get('path')=='/smartnet/smartnet-v54-psa.onnx');assert public_model['sha256']==sha(repo/'client/smartnet-assets/smartnet-v54-psa.onnx')
result={'rows':rows,'unmatchedPhaseProfileComparison':{**quiet_delta,'boundary':'Profiles used different complete zero prefixes/phases. This is not a causal guard ablation; use the existing30-scene shared-inference ablation instead.'},'publicModelSha256':public_model['sha256'],'publicAssetsManifestSha256':sha(captures/'served-source.json'),'boundary':'Exact public assets replay on this PC. Independent offline parity is not exact for every record and remains reported. Post-leveler and comfort use current local production sources. No capture device/browser AEC, account, RTP, friend runtime or full deployed-transport certification.'}
(root/'public-browser-results.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
print(json.dumps({'rows':[{k:r[k]for k in ['id','modelMatchesPhasePreservingReplayExactly','modelDifferenceMax','silentPrefixSamples','delaySamples','levelerGainRange','stats','failures','windows']}for r in rows],'quietGuardAblation':quiet_delta},indent=2))
