"""Run both pre-registered loss branches and compare paired full errors."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import time

import numpy as np
import torch

scripts = Path(__file__).parent
if not (scripts / 'erb_expanded_training.py').exists():
    sys.path.insert(0, str(scripts / 'control/source'))
from erb_expanded_training import save_json, sha

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
args = p.parse_args()
root = args.output
plan = json.loads((root / 'ab-plan-before-training.json').read_text())
assert sha(Path(__file__)) == sha(root / 'control/source/run-erb-loss-ab.py')
status = dict(stage='starting', complete=False, startedUnix=time.time(), productChanged=False)
try:
    for branch in plan['branches']:
        folder = Path(branch['root'])
        assert sha(folder / 'plan-before-training.json') == branch['planSha256']
        status.update(stage='running-branch', branch=branch['name'])
        save_json(root / 'ab-status.json', status)
        with (root / (branch['name'] + '-controller.log')).open('a', encoding='utf-8') as stream:
            subprocess.run([sys.executable, str(folder / 'source/run-expanded-study.py'), str(folder)],
                stdout=stream, stderr=subprocess.STDOUT, check=True)
    control, changed = [Path(r['root']) for r in plan['branches']]
    a = torch.load(control / 'checkpoint-2000.pt', map_location='cpu', weights_only=False)
    b = torch.load(changed / 'checkpoint-2000.pt', map_location='cpu', weights_only=False)
    assert a['sampler'] == b['sampler'], 'Input-sequence RNG/sampling state differs'
    first = json.loads((control / 'evaluation-2000/evaluation-results.json').read_text())
    second = json.loads((changed / 'evaluation-2000/evaluation-results.json').read_text())
    cases = {r['id']: r for r in json.loads((changed / 'corpus.json').read_text())['cases']}
    lookup = {r['id']: r for r in first['rows']['guarded']}
    groups = {}
    for name in sorted({r['evaluationGroup'] for r in cases.values()}):
        part = [r for r in second['rows']['guarded'] if cases[r['id']]['evaluationGroup'] == name]
        mix = [r for r in part if r['kind'] == 'mixture']
        delta = [r['eventErrorGainVsRawDb'] - lookup[r['id']]['eventErrorGainVsRawDb'] for r in mix]
        groups[name] = dict(pairedNewVsControlEventErrorMedianDb=float(np.median(delta)),
            pairedNewVsControlEventErrorP10Db=float(np.percentile(delta, 10)),
            changedRawEventErrorMedianDb=float(np.median([r['eventErrorGainVsRawDb'] for r in mix])),
            controlRawEventErrorMedianDb=float(np.median([lookup[r['id']]['eventErrorGainVsRawDb'] for r in mix])))
    final = dict(groups=groups, samplerStatesExactlyEqual=True,
        checkpointsSha256=dict(control=sha(control / 'checkpoint-2000.pt'),
            changed=sha(changed / 'checkpoint-2000.pt')),
        acceptedImprovement=False, productChanged=False,
        boundary='Paired full-error changes include voice distortion and noise. '
            'See unchanged strict speech/peak/noise gates in each branch. Reused development only.')
    save_json(root / 'ab-results.json', final)
    text = ['# Проверка нормировки потерь: две ветки', '',
        'Совпадают начальные веса, оптимизатор, выборка, seed, длина контекста, LR и бюджет. '
        'Финальные состояния генератора и выборки совпали. Менялся только event loss.', '',
        '| Группа | Контроль: выигрыш ошибки против raw | Новая нормировка | Медиана парной разницы |',
        '|---|---:|---:|---:|']
    for name, row in groups.items():
        text.append(f"| {name} | {row['controlRawEventErrorMedianDb']:.3f} дБ | "
                    f"{row['changedRawEventErrorMedianDb']:.3f} дБ | {row['pairedNewVsControlEventErrorMedianDb']:.3f} дБ |")
    text += ['', 'Это полная ошибка относительно чистой речи, не отдельное шумоподавление. '
        'Критерии сохранности речи и пиков остаются прежними. Автоматического принятия модели нет.']
    (root / 'report.md').write_text('\n'.join(text) + '\n', encoding='utf-8')
    status.update(stage='complete', complete=True, finishedUnix=time.time(), acceptedImprovement=False)
except Exception as error:
    status.update(stage='failed', error=repr(error), failedUnix=time.time())
    raise
finally:
    save_json(root / 'ab-status.json', status)
