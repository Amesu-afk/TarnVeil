"""Follow-up selected after observed per-hard-case SI gradients,not a blind study."""
import argparse
import copy
import json
from pathlib import Path
import shutil

from erb_expanded_training import save_json,sha
from erb_hard_probe import arm_weights


def main():
    p=argparse.ArgumentParser();p.add_argument('previous',type=Path);p.add_argument('output',type=Path)
    args=p.parse_args();previous,root=args.previous,args.output
    assert json.loads((previous/'study-status.json').read_text(encoding='utf-8'))['complete']
    assert root.is_dir()and not any(root.iterdir())
    old=json.loads((previous/'plan-before-training.json').read_text(encoding='utf-8'))
    scripts=Path(__file__).parent;code=root/'source';code.mkdir()
    names=sorted(set(old['sourceSha256'])|{Path(__file__).name,'audit-erb-si-components.py'})
    for name in names:shutil.copyfile(scripts/name,code/name)
    plan=copy.deepcopy(old)
    plan.update(arms=[dict(name=n,weights=arm_weights(n))for n in ['control','no-si']],
        sourceSha256={name:sha(code/name)for name in names},
        previousProbe=str(previous),previousProbeResultSha256=sha(previous/'hard-probe-results.json'),
        selectionHistory='Follow-up selected after per-case SI/event gradient audit and first probe outcomes;not pre-registered in the original three-arm study.',
        reportInterventionNote='no-si отличается от контроля только коэффициентом SI-SDR1→0. Остальные пять членов,данные,LR,начальные веса и порядок совпадают. ',
        boundary=old['boundary']+' Follow-up changes only SI-SDR coefficient versus a freshly repeated control. Selected after the first probe;not blind.')
    assert {k:v for k,v in plan['arms'][0]['weights'].items()if k!='siSdr'}=={k:v for k,v in plan['arms'][1]['weights'].items()if k!='siSdr'}
    save_json(root/'plan-before-training.json',plan)
    for arm in plan['arms']:(root/arm['name']).mkdir()
    print(json.dumps(dict(prepared=True,arms=[a['name']for a in plan['arms']],onlySiCoefficientDiffers=True)),flush=True)


if __name__=='__main__':main()
