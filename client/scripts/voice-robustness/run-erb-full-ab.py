"""Full matched runs, then final-only heldout speaker inference and comparison."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import time

import numpy as np
import soundfile as sf
import torch

base = Path(__file__).parent
if not (base / 'erb_expanded_training.py').exists():
    sys.path.insert(0, str(base / 'control/source'))
from erb_expanded_training import save_json, sha

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
args = p.parse_args()
root = args.output
plan = json.loads((root / 'full-ab-plan-before-training.json').read_text())
assert sha(Path(__file__)) == sha(root / 'control/source/run-erb-full-ab.py')
status = dict(stage='starting', complete=False, startedUnix=time.time(), productChanged=False)
try:
    for entry in plan['branches']:
        branch = Path(entry['root'])
        assert sha(branch / 'plan-before-training.json') == entry['planSha256']
        status.update(stage='training-development', branch=entry['name'])
        save_json(root / 'full-ab-status.json', status)
        with (root / (entry['name'] + '-controller.log')).open('a', encoding='utf-8') as output:
            subprocess.run([sys.executable, str(branch / 'source/run-expanded-study.py'), str(branch)],
                stdout=output, stderr=subprocess.STDOUT, check=True)
    paths = [Path(r['root']) for r in plan['branches']]
    states = [torch.load(p / 'checkpoint-2000.pt', map_location='cpu', weights_only=False) for p in paths]
    assert states[0]['sampler'] == states[1]['sampler'], 'Input RNG/sampler states differ'
    assert torch.equal(states[0]['torchRng'],states[1]['torchRng'])
    assert len(states[0]['cudaRng'])==len(states[1]['cudaRng'])
    assert all(torch.equal(a,b)for a,b in zip(states[0]['cudaRng'],states[1]['cudaRng']))
    save_json(root / 'sampler-equality.json', dict(exactlyEqual=True, torchRngExactlyEqual=True,
        cudaRngExactlyEqual=True, checkedAfterBothFinalModels=True))
    del states
    for label in ['heldout','heldout-long-pause']:
        for entry in plan['branches']:
            branch = Path(entry['root'])
            status.update(stage=label+'-final-only', branch=entry['name'])
            save_json(root / 'full-ab-status.json', status)
            if not (branch / f'evaluation-{label}-2000/grouped-results.json').exists():
                with (root / (entry['name'] + '-'+label+'.log')).open('a', encoding='utf-8') as output:
                    subprocess.run([sys.executable, str(branch / 'source/evaluate-expanded-checkpoint.py'),
                        str(branch), str(branch / 'checkpoint-2000.pt'), '--corpus',
                        str(root / 'heldout-corpus.json'), '--label', label],
                        stdout=output, stderr=subprocess.STDOUT, check=True)
    results = [json.loads((p / 'evaluation-heldout-2000/evaluation-results.json').read_text()) for p in paths]
    corpus = json.loads((root / 'heldout-corpus.json').read_text())
    cases = {r['id']: r for r in corpus['cases']}
    first = {r['id']: r for r in results[0]['rows']['guarded']}
    groups = {}
    for name in sorted({r['evaluationGroup'] for r in cases.values()}):
        rows = [r for r in results[1]['rows']['guarded']
                if cases[r['id']]['evaluationGroup'] == name and r['kind'] == 'mixture']
        delta = [r['eventErrorGainVsRawDb'] - first[r['id']]['eventErrorGainVsRawDb'] for r in rows]
        groups[name] = dict(pairedNewVsControlEventErrorMedianDb=float(np.median(delta)),
            pairedNewVsControlP10Db=float(np.percentile(delta,10)),
            changedRawEventErrorMedianDb=float(np.median([r['eventErrorGainVsRawDb'] for r in rows])),
            controlRawEventErrorMedianDb=float(np.median([first[r['id']]['eventErrorGainVsRawDb'] for r in rows])))
    grouped = [json.loads((p / 'evaluation-heldout-2000/grouped-results.json').read_text()) for p in paths]
    stress = {}
    for entry in plan['branches']:
        folder = Path(entry['root'])
        nominal = json.loads((folder/'evaluation-heldout-2000/evaluation-results.json').read_text())
        prolonged = json.loads((folder/'evaluation-heldout-long-pause-2000/evaluation-results.json').read_text())
        old = {r['id']:r for r in nominal['rows']['guarded']}
        stress[entry['name']] = {}
        for name in groups:
            part = [r for r in prolonged['rows']['guarded'] if cases[r['id']]['evaluationGroup']==name]
            mix = [r for r in part if r['kind']=='mixture']
            delta = [r['eventErrorGainVsRawDb']-old[r['id']]['eventErrorGainVsRawDb'] for r in mix]
            projections = []
            for row in part:
                if row['kind']!='control':
                    continue
                ident=row['id'];target=sf.read(cases[ident]['target'],dtype='float64')[0]
                before=sf.read(folder/'evaluation-heldout-2000/guarded'/(ident+'.wav'),dtype='float64')[0]
                after=sf.read(folder/'evaluation-heldout-long-pause-2000/guarded'/(ident+'.wav'),dtype='float64')[0]
                projections.append(float(20*np.log10(max(abs(float(np.dot(after,target))),1e-30)/
                    max(abs(float(np.dot(before,target))),1e-30))))
            stress[entry['name']][name]=dict(paired30sVsNominalEventErrorMedianDb=float(np.median(delta)),
                paired30sVsNominalEventErrorP10Db=float(np.percentile(delta,10)),
                worstAbsoluteCleanProjectionChangeDb=max(abs(v) for v in projections))
    summary = dict(groups=groups, samplerStatesExactlyEqual=True, neuralOnly30sStress=stress,
        strictGates={entry['name']:{k:v['gates'] for k,v in g['groups'].items()}
                     for entry,g in zip(plan['branches'],grouped)},
        sourceSha256=sha(Path(__file__)), acceptedImprovement=False, productChanged=False,
        boundary='Paired full-error gains include speech changes and residual noise. '
            'One new heldout published speaker was not evaluated until both final models fixed. '
            'Original shipping-model exposure unknown,no physical-device acceptance.')
    save_json(root / 'full-ab-results.json', summary)
    text = ['# Полное обучение: результат двух веток', '',
        'В обеих ветках обучались все 1 784 358 параметров. Данные, начальные веса, '
        'новые оптимизаторы, seed и режим предыстории одинаковы; отличается только event loss. '
        'Финальное состояние выборки и RNG совпало.', '',
        '| Группа | Контроль против raw | Новая нормировка против raw | Медиана парной разницы |',
        '|---|---:|---:|---:|']
    for name,r in groups.items():
        text.append(f"| {name} | {r['controlRawEventErrorMedianDb']:.3f} дБ | "
            f"{r['changedRawEventErrorMedianDb']:.3f} дБ | {r['pairedNewVsControlEventErrorMedianDb']:.3f} дБ |")
    text += ['', 'Это полная ошибка, а не отдельное подавление шума. Критерии речи, пиков и '
        'тишины сохранены в full-ab-results.json и отчётах каждой ветки. Автоматического принятия нет.', '',
        'hifitts-heldout24 — 24 сцены с одним новым для этой экспериментальной линии диктором, '
        'а не 24 голоса или устройства. Оценка проведена только после фиксации обоих кандидатов.', '',
        'Дополнительно выполнен стресс-тест нейронного состояния после30с цифровой тишины. '
        'Он сравнивает каждый кандидат с собой и raw;DSP/guard и эталон текущей модели не прогревались30с. '
        'Это не сертификация всей цепочки звонка. Результат: '+json.dumps(stress)]
    (root / 'report.md').write_text('\n'.join(text)+'\n',encoding='utf-8')
    status.update(stage='complete', complete=True, finishedUnix=time.time(), acceptedImprovement=False)
except Exception as error:
    status.update(stage='failed', error=repr(error), failedUnix=time.time())
    raise
finally:
    save_json(root / 'full-ab-status.json', status)
