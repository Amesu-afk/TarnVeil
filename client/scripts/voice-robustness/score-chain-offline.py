"""Audit equal-input offline branches without picking an alignment from targets."""
import hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
root=Path(__file__).resolve().parents[3];out=root/'output/voice-chain-20261019';folder=out/'fresh/echo';manifest=json.loads((folder/'cases.json').read_text(encoding='utf-8'));selection=json.loads((out/'selection.json').read_text(encoding='utf-8'))
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
def load(p):return json.loads(p.read_text(encoding='utf-8'))
def read(p):
 x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
def rms(x):return float(np.sqrt(np.mean(x*x)))
def db(x):return float(20*np.log10(max(float(x),1e-12)))
runs={speaker:load(out/'offline'/speaker/'run.json')for speaker in selection['speakers']};rows=[];controls=[];files={}
for speaker,run in runs.items():
 assert run['modelSha256']==selection['modelSha256'] and run['quietProtection']==selection['profile'] and run['fixedModelAlignmentSamples']==304
 assert run['corpusSha256']==sha(out/'subsets'/speaker/'cases.json') and len(run['rows'])==18
 for name,value in run['sources'].items():assert value==(selection['productionSources'][name] if name in selection['productionSources'] else selection['sources'][name])
 for row in run['rows']:
  path=out/'offline'/speaker/(row['id']+'.wav');assert sha(path)==row['sha256'];files[str(path.relative_to(root))]=row['sha256']
for c in manifest['cases']:
 run=runs[c['referenceSpeaker']];by_id={r['id']:r for r in run['rows']};s=read(folder/c['target']);x=read(folder/c['input']);waves={k:read(out/'offline'/c['referenceSpeaker']/(c['id']+'--'+k+'.wav'))for k in ['fast','baseline','chain']}
 for variant in waves:
  r=by_id[c['id']+'--'+variant];assert r['inputSha256']==sha(folder/c['input']) and r['referenceSha256']==sha(folder/c['reference'])
 is_control=c['condition'].startswith('no-echo');item={'id':c['id'],'condition':c['condition'],'referenceSpeaker':c['referenceSpeaker'],'desiredSpeaker':c['desiredSpeaker'],'windows':[]}
 for start,end in [(6.5,9.5),(10.5,13.5),(17.5,19.5)]:
  sl=slice(int(start*48000),int(end*48000));target=s[sl];w={'start':start,'end':end}
  for variant,y in waves.items():
   error=rms(y[sl]-target);gain=float(np.dot(target,y[sl])/max(np.dot(target,target),1e-24));w[variant]={'errorRms':error,'errorSnrDb':db(rms(target))-db(error),'projectedGainDb':db(abs(gain))}
  w['deltaErrorSnrDb']=w['chain']['errorSnrDb']-w['baseline']['errorSnrDb'];item['windows'].append(w)
 if is_control:controls.append({'id':c['id'],'fastBitExact':bool(np.array_equal(x,waves['fast'])),'modelBranchBitExact':bool(np.array_equal(waves['baseline'],waves['chain']))})
 rows.append(item)
regressions=[{'id':r['id'],'condition':r['condition'],**w}for r in rows for w in r['windows'] if w['deltaErrorSnrDb']<selection['checks']['noNewFullErrorRegressionDb']]
quiet=[{'id':r['id'],'gainDb':w['chain']['projectedGainDb']}for r in rows if r['condition'].endswith('-quiet')for w in r['windows']]
result={'metricSha256':sha(Path(__file__)),'selectionSha256':sha(out/'selection.json'),'rows':rows,'controls':controls,'regressionsOver0_2Db':regressions,'quietProjectedGainRangeDb':[min(r['gainDb']for r in quiet),max(r['gainDb']for r in quiet)],'files':files,'boundary':'Deterministic full desired-waveform error, synthesis alignment304 fixed from production DSP. Quiet is scaled corpus speech, not recorded whisper. No browser async playout, native capture AEC, acoustic devices or listening acceptance.'}
(out/'offline-results.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps({k:result[k]for k in ['controls','regressionsOver0_2Db','quietProjectedGainRangeDb']},indent=2))
