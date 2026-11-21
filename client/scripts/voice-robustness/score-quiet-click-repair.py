"""Three-way development screen; preserve fixed gates and absolute residuals."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--root',default='output/voice-quiet-click-repair-20261021');p.add_argument('--candidate',default='quiet-repair400');p.add_argument('--corpus',default='output/voice-quiet-click-repair-20261021/development/click');a=p.parse_args()
repo=Path(__file__).resolve().parents[3];root=(repo/a.root).resolve();corpus=(repo/a.corpus).resolve();sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'));rms=lambda x:float(np.sqrt(np.mean(x*x)));db=lambda v:float(20*np.log10(max(abs(float(v)),1e-20)))
def read(path):
 x,sr=sf.read(path,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
names=['smartnet-v54-psa','quiet-encoder800',a.candidate];runs={name:load(corpus/name/'run.json')for name in names};manifest=load(corpus/'cases.json');selection=load(root/'selection.json');rows=[];events=[]
assert selection['repairGate']=={'normalPauseWorstPeakRegressionMaxDb':.2,'normalSpeechWorstErrorRegressionMaxDb':.2,'quietPauseWorstPeakRegressionVsAcceptedMaxDb':1.,'quietCleanWholeErrorRegressionVsAcceptedMaxDb':.2,'quietSpeechWholeErrorRegressionVsAcceptedMaxDb':.2},'Scorer must implement the frozen gate exactly'
assert len({r['corpusSha256']for r in runs.values()})==1
for scene in manifest['cases']:
 ident=scene['id'];signals={}
 for name in names:
  record=next(r for r in runs[name]['rows']if r['id']==ident);path=corpus/name/(ident+'.wav');assert sha(path)==record['sha256']and sha(Path(scene['input']))==record['inputSha256'];signals[name]=read(path)
 target=read(Path(scene['target']));sl=slice(144000,336000);errors={k:db(rms(v[sl]-target[sl]))for k,v in signals.items()};row={'id':ident,'kind':scene['kind'],'attenuationDb':scene['attenuationDb'],'speechErrorRmsDbfs':errors,'speechErrorGainVsShippingDb':errors[names[0]]-errors[names[2]],'speechErrorGainVsAcceptedDb':errors[names[1]]-errors[names[2]],'targetRmsDbfs':db(rms(target[sl])),'voiceProjectionDeltaVsAcceptedDb':db(np.dot(signals[names[2]][sl],target[sl]))-db(np.dot(signals[names[1]][sl],target[sl]))};rows.append(row)
 for at in scene.get('events',[]):
  lo=max(0,at-480);hi=min(len(target),at+5760)
  if lo>=48000 and hi<144000 or lo>348000 and hi<432000:kind='pause'
  elif lo>153600 and hi<326400 and rms(target[lo:hi])>10**(-42/20)*10**(-scene['attenuationDb']/20):kind='speech'
  else:continue
  e={k:db(np.max(abs(v[lo:hi]-target[lo:hi])))for k,v in signals.items()};events.append({'id':ident,'sample':at,'kind':kind,'attenuationDb':scene['attenuationDb'],'peakErrorDbfs':e,'gainVsShippingDb':e[names[0]]-e[names[2]],'gainVsAcceptedDb':e[names[1]]-e[names[2]]})
def dist(level,kind,key):
 group=[e[key]for e in events if e['attenuationDb']==level and e['kind']==kind];return {'count':len(group),'median':float(np.median(group)),'min':min(group),'max':max(group),'regressionsOverPoint2':sum(v<-.2 for v in group)}
quiet_clean=[r for r in rows if r['kind']=='control'and r['attenuationDb']==18];quiet_mix=[r for r in rows if r['kind']=='mixture'and r['attenuationDb']==18]
normal_pause=dist(0,'pause','gainVsShippingDb');normal_speech=dist(0,'speech','gainVsShippingDb');quiet_pause=dist(18,'pause','gainVsAcceptedDb')
gate={'normalPause':normal_pause['min']>=-.2,'normalSpeech':normal_speech['min']>=-.2,'quietPauseRetained':quiet_pause['min']>=-1.,'quietCleanRetained':all(r['speechErrorGainVsAcceptedDb']>=-.2 for r in quiet_clean),'quietMixtureRetained':all(r['speechErrorGainVsAcceptedDb']>=-.2 for r in quiet_mix)}
result={'modelSha256':runs[names[2]]['modelSha256'],'selectionSha256':sha(root/'selection.json'),'corpusSha256':sha(corpus/'cases.json'),'rows':rows,'events':events,'summary':{'repairGate':gate,'passesRepairGate':all(gate.values()),'normalPauseVsShipping':normal_pause,'normalSpeechVsShipping':normal_speech,'quietPauseVsAccepted':quiet_pause,'quietPauseVsShipping':dist(18,'pause','gainVsShippingDb'),'quietSpeechVsShipping':dist(18,'speech','gainVsShippingDb'),'worstQuietCleanErrorGainVsAcceptedDb':min(r['speechErrorGainVsAcceptedDb']for r in quiet_clean),'worstQuietMixtureErrorGainVsAcceptedDb':min(r['speechErrorGainVsAcceptedDb']for r in quiet_mix)},'worstNormalEvents':sorted([e for e in events if e['attenuationDb']==0],key=lambda e:e['gainVsShippingDb'])[:12],'boundary':'38 reused development scenes, including prior v2 validation with known failures. Under-speech peak error includes speech distortion, not isolated click noise. Fixed repair gate is separate from original strict screen and listening feedback; no thresholds changed.'}
result.update({'scorerSha256':sha(Path(__file__)),'runHashes':{name:sha(corpus/name/'run.json')for name in names}})
(root/'repair-screen.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps({'summary':result['summary'],'worstNormal':result['worstNormalEvents'][:3]},indent=2))
