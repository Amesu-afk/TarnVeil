"""Close the context repair honestly and link the next controlled pilot."""
import argparse
import json
from pathlib import Path

from erb_expanded_training import save_json, sha

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
p.add_argument('--next-pilot', type=Path, required=True)
args = p.parse_args()
root = args.output
status = json.loads((root / 'study-status.json').read_text())
assert status['complete'] and status['lastEvaluatedOptimizerStep'] == 22000
evaluations = {step: json.loads((root / f'evaluation-{step}/grouped-results.json').read_text())
               for step in [20500, 21000, 22000]}
plan = json.loads((args.next_pilot / 'plan-before-training.json').read_text())
assert plan['phaseAdapterOnly'] and plan['optimizerSteps'] == 1000
record = dict(contextRepairComplete=True, optimizerStep=22000,
    checkpointSha256=sha(root / 'checkpoint-22000.pt'),
    fullAcceptance=False, evaluationGroups=evaluations[22000]['groups'],
    nextPilot=str(args.next_pilot), nextPilotPlanSha256=sha(args.next_pilot / 'plan-before-training.json'),
    note='22000is the fixed control for the next feature test,not a claim that it is the best checkpoint. '
        '20500and21000remain available and their failures are retained.',
    productChanged=False, acceptedImprovement=False)
save_json(root / 'context-final-summary.json', record)
text = ['# Коррекция предыстории завершена', '',
    'Выполнены все 2000 дополнительных обновлений: шаг 22 000 сохранён и оценён. '
    'Модель приложения не менялась.', '',
    'На повторной клавиатурной группе прошли проверки сохранности чистой речи, '
    'окон по 100 мс и тихой речи со щелчками. На других двух группах остаются '
    'локальные регрессии и провалы тихих смесей. Все группы пока не проходят полный набор критериев.', '',
    '| Контрольная точка | Новая клавиатура: выигрыш полной ошибки против raw | Старые 72 | Другие 24 |',
    '|---:|---:|---:|---:|']
for step, evaluation in evaluations.items():
    groups = evaluation['groups']
    text.append(f"| {step} | {groups['fresh-keyboard24']['eventErrorGainVsRawMedianDb']:.3f} дБ | "
                f"{groups['known72']['eventErrorGainVsRawMedianDb']:.3f} дБ | "
                f"{groups['new24']['eventErrorGainVsRawMedianDb']:.3f} дБ |")
text += ['', 'Эти значения включают искажения голоса и остаточный шум. Это не отдельное '
    'измерение подавления кликов. Выигрыш слишком мал, чтобы объявлять задачу решённой.', '',
    'Следующий опыт проверяет только новую информацию: два предыдущих спектральных кадра '
    'дают фазовый шаг, изменение фазового шага и относительные изменения амплитуды. '
    'Шесть признаков поступают в отдельную небольшую голову. Обучаются только её 146 параметров; '
    'все исходные веса основы 22k фиксированы и проверяются по каждому тензору при оценке.', '',
    'Начальный перенос проверен: CPU-контракт сохраняет функцию точно, максимальное различие '
    'PCM в обученном GPU-тесте — 1.19e-7 в пределах объявленной численной проверки, '
    'без утверждения о битовом совпадении. Градиенты конечны и отсутствуют у замороженных весов. '
    'Новый оптимизатор относится только к 146 параметрам; это не продолжение старого AdamW.', '',
    'В нативном PyTorch на одном потоке p95 обработки кадра около 4.51 мс без DSP, защиты, '
    'кодека и WASM. Это не подтверждает работу всей цепочки в реальном времени.', '',
    '1000 обновлений, проверки на 250/500/1000. Пул и потери оставлены теми же для отдельной '
    'проверки фазовой информации. Подготовленные 86.77 часа пока не добавлялись. '
    'Основа 22k используется как фиксированный контроль, а не как доказанно лучшая точка; '
    'результаты 20.5k и 21k сохранены для сравнения.', '',
    f"[Статус следующего опыта]({args.next_pilot.as_posix()}/study-status.json).", '',
    f"[Финальный отчёт и аудио коррекции]({root.as_posix()}/evaluation-22000/report.md).", '',
    'Все 120 сцен повторно используются как development. Новые веса не приняты для приложения; '
    'прослушивание, новые источники и реальное устройство остаются отдельными проверками.']
(root / 'context-final-report.md').write_text('\n'.join(text) + '\n', encoding='utf-8')
print(json.dumps(dict(contextStep=22000, allGroupsPassed=False,
    nextPilot=str(args.next_pilot), trainableParameters=146)), flush=True)
