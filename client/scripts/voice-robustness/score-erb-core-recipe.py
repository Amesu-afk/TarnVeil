"""Reuse frozen metric implementation; correct dataset metadata for this run."""
import argparse,contextlib,hashlib,io,json,runpy,sys
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();root=a.output
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
lab=root.parent if(root.parent/'voice-erb-banded-crn-20261024').exists()else root.parent.parent
frozen=lab/'voice-erb-banded-crn-20261024/score-erb-banded-crn.py';identity=load(frozen.parent/'score-plan-before-scoring.json')
assert sha(frozen)==identity['sourceSha256']and len(load(root/'corpus.json')['cases'])==96
wrapper_plan=dict(frozenMetricSource=str(frozen),frozenMetricSourceSha256=sha(frozen),wrapperSha256=sha(Path(__file__)),
    dataset='72continuity scenes plus24new mixtures frozen before this run. Primary new24 subgroup evaluated separately,not pooled into a claim of fresh96.',
    operation='Run original fixed metrics unchanged. Update only dataset/scope metadata afterwards; group-erb-core-results.py computes explicit new24 gates and examples.')
(root/'recipe-score-wrapper-plan.json').write_text(json.dumps(wrapper_plan,indent=2),encoding='utf-8')
sys.argv=[str(frozen),str(root)]
with contextlib.redirect_stdout(io.StringIO()):runpy.run_path(str(frozen),run_name='__main__')
result=load(root/'evaluation-results.json');result['boundary']='96evaluation scenes:72continuity plus24new mixtures frozen before training. New model trained on broad369speech/127noise pool; old split=train denotes source-exposed continuity cases,not fixed optimized training mixtures. No closedp295/p300/p302 or private capture. Native neural output plus actual JS synthesis/guard; no browser/device acceptance.'
result['scoreWrapperPlanSha256']=sha(root/'recipe-score-wrapper-plan.json');result['frozenScoreSourceSha256']=sha(frozen)
if(root/'calibration-result.json').exists():
    result['gainCalibrationSha256']=sha(root/'calibration-result.json');result['boundary']+=' Gain variant uses one training-only fitted scalar. Earlier validation informed the calibration decision; these results are development,not new independent acceptance.'
(root/'evaluation-results.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(dict(scoredCases=96,metricsReusedExactly=True,primaryProfile='guarded',subgroupsPending=True)))
