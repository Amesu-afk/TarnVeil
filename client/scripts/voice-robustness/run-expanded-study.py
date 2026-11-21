"""Run the fixed checkpoint sequence and evaluate each; no deployment."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time

from erb_expanded_training import save_json, sha

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
args = p.parse_args()
root = args.output
plan = json.loads((root / 'plan-before-training.json').read_text())
code = root / 'source'
started = time.time()
status = dict(stage='starting', complete=False, startedUnix=started,
    planSha256=sha(root / 'plan-before-training.json'), productChanged=False)
save_json(root / 'study-status.json', status)
try:
    for step in plan['snapshots']:
        assert shutil.disk_usage(root).free >= plan.get('minimumFreeDiskBytes', 0), 'Insufficient space;all existing artifacts retained'
        target = root / f'checkpoint-{step}.pt'
        if not target.exists():
            status.update(stage='training', targetOptimizerStep=step)
            save_json(root / 'study-status.json', status)
            command = [sys.executable, str(code / 'erb_expanded_training.py'),
                str(root), '--stop-after', str(step)]
            if (root / 'checkpoint-last.pt').exists():
                command += ['--resume', str(root / 'checkpoint-last.pt')]
            elif plan.get('parentCheckpoint'):
                command += ['--fork-from', plan['parentCheckpoint']]
            elif plan.get('warmStartCheckpoint'):
                command += ['--warm-start', plan['warmStartCheckpoint']]
            elif plan.get('baseCheckpoint'):
                command += ['--initialize-base', plan['baseCheckpoint']]
            with (root / f'train-through-{step}.log').open('a', encoding='utf-8') as stream:
                subprocess.run(command, stdout=stream, stderr=subprocess.STDOUT, check=True)
        evaluation = root / f'evaluation-{step}'
        if not (evaluation / 'grouped-results.json').exists():
            assert shutil.disk_usage(root).free >= plan.get('minimumFreeDiskBytes', 0), 'Insufficient evaluation space;all artifacts retained'
            status.update(stage='evaluating', optimizerStep=step)
            save_json(root / 'study-status.json', status)
            with (root / f'evaluate-{step}.log').open('a', encoding='utf-8') as stream:
                subprocess.run([sys.executable, str(code / 'evaluate-expanded-checkpoint.py'),
                    str(root), str(target)], stdout=stream, stderr=subprocess.STDOUT, check=True)
        status.update(lastEvaluatedOptimizerStep=step)
        print(json.dumps(dict(stage='checkpoint-evaluated', optimizerStep=step)), flush=True)
    status.update(stage='complete', complete=True, finishedUnix=time.time(),
        acceptedImprovement=False, boundary='Fixed research run completed; inspect development failures and listen before any acceptance.')
except Exception as error:
    status.update(stage='failed', error=repr(error), failedUnix=time.time())
    raise
finally:
    save_json(root / 'study-status.json', status)
