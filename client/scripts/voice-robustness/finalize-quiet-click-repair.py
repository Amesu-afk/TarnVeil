"""Freeze analysis provenance and verify PCM comparison gains without rerunning NN."""
import hashlib,json,shutil,subprocess,sys
from pathlib import Path
import numpy as np
import soundfile as sf
repo=Path(__file__).resolve().parents[3];scripts=Path(__file__).parent;corpus=repo/'output/voice-quiet-click-repair-20261021/development/click';sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
subprocess.run([sys.executable,'-B',str(scripts/'report-quiet-click-repair.py')],cwd=repo,check=True)
manifest=load(corpus/'cases.json');wav_count=0
for name in ['smartnet-v54-psa','quiet-encoder800','quiet-repair400','quiet-repair1600']:
 run=load(corpus/name/'run.json');assert run['corpusSha256']==sha(corpus/'cases.json')and run['profile']=='protect12-bounded-v1';assert run['guardSha256']==sha(repo/'client/src/lib/audio/smartnetQuietProtection.ts')and run['dspSha256']==sha(repo/'client/src/lib/audio/smartnetDsp.ts')
for dirname in ['voice-quiet-click-repair-20261021','voice-quiet-click-repair-v2-20261021']:
 root=repo/'output'/dirname;selection=load(root/'selection.json');assert sha(root/'trainer-frozen.py')==selection['trainingScriptSha256']and sha(root/'training-sources.json')==selection['trainingSourcesSha256'];assert not(root/'fresh/click/cases.json').exists()
 examples=load(root/'listening/examples.json')
 for e in examples['examples']:
  folder=Path(e['folder']);scene=next(c for c in manifest['cases']if c['id']==e['scene']);sl=slice(round(e['sourceStart']*48000),round(e['sourceEnd']*48000));paths={'shipping':corpus/'smartnet-v54-psa'/(e['scene']+'.wav'),'accepted':corpus/'quiet-encoder800'/(e['scene']+'.wav'),'repair':corpus/examples['candidate']/(e['scene']+'.wav'),'target':Path(scene['target'])}
  for label,path in paths.items():
   assert sha(path)==e['sourceHashes'][label];source,sr=sf.read(path,dtype='float64');decoded,rate=sf.read(folder/(label+'.wav'),dtype='float64');assert sr==rate==48000 and np.max(abs(decoded-source[sl]*e['commonGain']))<=.50001/2**23
  for filename,digest in e['files'].items():
   path=folder/filename;assert sha(path)==digest;x,sr=sf.read(path);assert sr==48000 and x.ndim==1 and np.isfinite(x).all()and np.max(abs(x))<1;wav_count+=1
 frozen=root/'analysis-frozen';frozen.mkdir(exist_ok=True)
 for name in ['check-quiet-click-model.py','screen-quiet-click-model.py','score-quiet-click-repair.py','make-quiet-click-repair-examples.py','report-quiet-click-repair.py','finalize-quiet-click-repair.py']:
  target=frozen/name
  if target.exists():assert sha(target)==sha(scripts/name)
  else:shutil.copyfile(scripts/name,target)
 files=[root/'selection.json',root/'training-result.json',root/'repair-screen.json',root/'model-checks.json',root/'human-feedback.json',root/'listening/examples.json',*frozen.iterdir()]
 (root/'stage-evidence.json').write_text(json.dumps({'files':{str(path.relative_to(root)):sha(path)for path in files},'allFourModelsShareFrozenManifestAndCurrentDspGuard':True,'listeningCommonGainsVerifiedToHalfPcm24Lsb':True,'freshReserveGenerated':False,'shippingModelSha256':sha(repo/'client/smartnet-assets/smartnet-v54-psa.onnx')},indent=2),encoding='utf-8')
print(json.dumps({'comparisonWavsValidated':wav_count,'freshReserveGenerated':False,'shippingModelSha256':sha(repo/'client/smartnet-assets/smartnet-v54-psa.onnx')}))
