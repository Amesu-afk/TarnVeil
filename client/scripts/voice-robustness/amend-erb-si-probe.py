"""Record a pre-training protocol revision after the clean-SI decomposition."""
import argparse
import json
from pathlib import Path
import shutil

from erb_expanded_training import save_json,sha
from erb_hard_probe import arm_weights


def main():
    p=argparse.ArgumentParser();p.add_argument('output',type=Path);args=p.parse_args();root=args.output
    assert not(root/'study-status.json').exists(),'Never revise a started experiment'
    plan_path=root/'plan-before-training.json';old_sha=sha(plan_path)
    plan=json.loads(plan_path.read_text(encoding='utf-8'))
    assert (root/'si-source-audit.json').exists()
    archive=root/'protocol-revision-1';archive.mkdir()
    shutil.copyfile(plan_path,archive/'plan-before-training.json')
    shutil.copytree(root/'source',archive/'source')
    names=sorted(set(plan['sourceSha256'])|{Path(__file__).name})
    scripts=Path(__file__).parent
    for name in names:shutil.copyfile(scripts/name,root/'source'/name)
    plan.update(arms=[dict(name=n,weights=arm_weights(n))for n in ['control','no-si','clean-si-off']],
        sourceSha256={name:sha(root/'source'/name)for name in names},
        preparedRevision=2,previousPreparedPlanSha256=old_sha,
        selectionHistory=plan['selectionHistory']+' Before any optimizer updates,the paired-clean SI gradient dominated. Added clean-si-off;revision1code/plan retained.',
        reportInterventionNote='no-si убирает весь SI-SDR,остальные пять членов сохранены. clean-si-off убирает SI-SDR только для парной чистой дорожки;исходный вес каждой смеси1/5 сохраняется,другие потери не меняются. ',
        boundary='Posthoc hard-example mechanism probe after the32-mixture memorization run. '
            'Control versus no-si(all SI removed)versus clean-si-off(only the paired-clean SI contribution removed). '
            'Mixture SI keeps its original1/5weight per example,not renormalized. Other30examples test forgetting '
            'of previously trained data,not generalization. Plan revision completed before training, '
            'after the local gradient audit. No app change,new heldout or promotion.')
    (root/'clean-si-off').mkdir()
    save_json(plan_path,plan)
    save_json(root/'protocol-revision.json',dict(oldPlanSha256=old_sha,newPlanSha256=sha(plan_path),
        optimizerUpdatesBeforeRevision=0,oldCodeAndPlanPreserved=True,
        reason='Paired-clean SI dominated local gradients;add a single-contribution intervention.'))
    print(json.dumps(dict(preparedRevision=2,arms=[a['name']for a in plan['arms']],optimizerUpdatesBeforeRevision=0)),flush=True)


if __name__=='__main__':main()
