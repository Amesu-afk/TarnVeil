"""Record sampler review changes before the first optimizer update."""
import argparse,hashlib,json,shutil
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();r=a.output;scripts=Path(__file__).parent;sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
assert not(r/'training-result.json').exists()and not(r/'training-progress.json').exists()
plan_path=r/'plan-before-training.json';plan=json.loads(plan_path.read_text());old=sha(plan_path)
shutil.copyfile(plan_path,r/'plan-initial-preparation.json');shutil.copyfile(r/'train-erb-core-recipe.py',r/'train-erb-core-recipe.initial.py')
if(r/'preflight.json').exists():shutil.copyfile(r/'preflight.json',r/'preflight-initial-coverage.json')
name='train-erb-core-recipe.py';shutil.copyfile(scripts/name,r/name);plan['sourceSha256'][name]=sha(scripts/name)
plan['preparationRevision']=dict(beforeFirstOptimizerUpdate=True,initialPlanSha256=old,reason='Train-only sampler review: avoid amplifying event-free background excerpts; finite voiced fallback. Initial preflight used correlated step/quiet parity and mostly exercised mouse; coverage check corrected. Frozen validation waveforms and all loss/quality thresholds unchanged.')
plan_path.write_text(json.dumps(plan,indent=2),encoding='utf-8');print(json.dumps(plan['preparationRevision'],indent=2))
