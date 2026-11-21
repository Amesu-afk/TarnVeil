"""Reuse already exposed test scenes as repair development, with verified outputs."""
import hashlib,json,shutil
from pathlib import Path
repo=Path(__file__).resolve().parents[3];out=repo/'output/voice-quiet-click-repair-20261021';folder=out/'development/click';sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
assert not(folder/'cases.json').exists();folder.mkdir(parents=True,exist_ok=True)
sources=[repo/'output/voice-quiet-click-model-v2-20261021/development/click',repo/'output/voice-quiet-click-validation-20261021/click'];scenes=[];allrows={'smartnet-v54-psa':[],'quiet-encoder800':[]};runs={k:[]for k in allrows};manifests=[]
for corpus in sources:
 manifest=load(corpus/'cases.json');manifests.append({'path':str(corpus/'cases.json'),'sha256':sha(corpus/'cases.json')})
 for ident in allrows:
  run=load(corpus/ident/'run.json');assert run['corpusSha256']==sha(corpus/'cases.json');runs[ident].append(run)
 for original in manifest['cases']:
  scene=original.copy();assert not any(c['id']==scene['id']for c in scenes)
  for key in ['input','target','noise']:
   if key in scene:scene[key]=str((corpus/scene[key]).resolve())
  for ident in allrows:
   row=next(r for r in runs[ident][-1]['rows']if r['id']==scene['id']);wave=corpus/ident/(scene['id']+'.wav');assert sha(wave)==row['sha256']and sha(Path(scene['input']))==row['inputSha256'];(folder/ident).mkdir(exist_ok=True);shutil.copyfile(wave,folder/ident/wave.name);allrows[ident].append(row)
  scenes.append(scene)
data={'cases':scenes,'rate':48000,'sourceManifests':manifests,'boundary':'38 REUSED DEVELOPMENT scenes. Includes previously frozen v2 validation, now exposed failures; not fresh for repair-model selection. No training uses these audio sources. New validation reserve is separate in selection.json.'};(folder/'cases.json').write_text(json.dumps(data,indent=2),encoding='utf-8')
for ident in allrows:
 assert len({r['modelSha256']for r in runs[ident]})==1
 (folder/ident/'run.json').write_text(json.dumps({**runs[ident][0],'rows':allrows[ident],'corpusSha256':sha(folder/'cases.json'),'sourceRuns':[{'corpusSha256':r['corpusSha256'],'modelSha256':r['modelSha256']}for r in runs[ident]],'boundary':data['boundary']},indent=2),encoding='utf-8')
print(json.dumps({'developmentScenes':len(scenes),'borrowedOutputModels':list(allrows),'manifestSha256':sha(folder/'cases.json')}))
