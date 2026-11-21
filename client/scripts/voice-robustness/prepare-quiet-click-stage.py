import argparse,hashlib,json,shutil
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('output');a=p.parse_args();repo=Path(__file__).resolve().parents[3];out=Path(a.output).resolve();corpus=repo/'output/voice-robustness-20261018/click-holdout/click';sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
ids=['clean-p231-a0','clean-p231-a18','clean-p232-a18','clean-p233-a18','p231-mouse1-a0','p231-mouse1-a18','p232-mouse0-a18','p233-mouse3-a18'];manifest=load(corpus/'cases.json');old=load(corpus/'smartnet-v54-psa/run.json');scenes=[];rows=[];folder=out/'development/click';baseline=folder/'smartnet-v54-psa';baseline.mkdir(parents=True,exist_ok=True)
if(folder/'cases.json').exists():raise RuntimeError('Existing stage')
for ident in ids:
 c=next(c.copy()for c in manifest['cases']if c['id']==ident);r=next(r.copy()for r in old['rows']if r['id']==ident)
 assert sha(corpus/c['input'])==r['inputSha256']and sha(corpus/'smartnet-v54-psa'/(ident+'.wav'))==r['sha256']
 for key in ['input','target','noise']:
  if key in c:c[key]=str((corpus/c[key]).resolve())
 shutil.copyfile(corpus/'smartnet-v54-psa'/(ident+'.wav'),baseline/(ident+'.wav'));scenes.append(c);rows.append(r)
data={**manifest,'cases':scenes,'boundary':'Eight development scenes reused from prior experiments. Not a fresh independent benchmark. Inputs and borrowed baseline outputs hash verified; no personal takes.'};(folder/'cases.json').write_text(json.dumps(data,indent=2),encoding='utf-8');new={**old,'corpusSha256':sha(folder/'cases.json'),'rows':rows,'borrowedBaselineRunSha256':sha(corpus/'smartnet-v54-psa/run.json'),'boundary':'Borrowed frozen current-production output; not a newly executed baseline. Every source and output SHA checked.'};(baseline/'run.json').write_text(json.dumps(new,indent=2),encoding='utf-8');print(json.dumps({'developmentCases':len(scenes),'manifestSha256':sha(folder/'cases.json')}))
