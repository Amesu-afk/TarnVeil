"""Report the measured state failure without relaxing existing quality gates."""
import argparse
import json
from pathlib import Path

import numpy as np

from erb_expanded_training import save_json, sha

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
p.add_argument('--study', type=Path, required=True)
p.add_argument('--repair', type=Path, required=True)
args = p.parse_args()
root, study = args.output, args.study
diagnostic = json.loads((root / 'diagnostic-results.json').read_text())
corpus = json.loads((root / 'corpus.json').read_text())
cases = {s['id']: s for s in corpus['cases']}
comparison = {}
for label, folder in [('completed20000', study / 'evaluation-20000'), ('coldCounterfactual', root)]:
    result = json.loads((folder / 'evaluation-results.json').read_text())
    for group in sorted({s['evaluationGroup'] for s in corpus['cases']}):
        values = [r for r in result['rows']['guarded'] if cases[r['id']]['evaluationGroup'] == group]
        mix = [r for r in values if r['kind'] == 'mixture']
        clean = [r for r in values if r['kind'] == 'control']
        comparison.setdefault(group, {})[label] = dict(
            eventErrorGainVsRawMedianDb=float(np.median([r['eventErrorGainVsRawDb'] for r in mix])),
            worstClean100msGainVsCurrentDb=min(r['worstActive100ms']['errorGainVsCurrentDb'] for r in clean))
prefix = [dict(seconds=r['prefixSeconds'], cleanErrorToSpeechDb=r['tracks'][4]['errorToSpeechDb'],
    cleanCorrelatedProjectionDb=r['tracks'][4]['projectionDb']) for r in diagnostic['prefixSweep']]
summary = dict(comparison=comparison, trainOnlySameClipPrefixSweep=prefix,
    fftParity=diagnostic['fftParity'], streaming=diagnostic['streaming'],
    checkpointSha256=diagnostic['checkpointSha256'], diagnosticSha256=sha(root / 'diagnostic-results.json'),
    undefinedMetricNote='Original diagnostic clean track errorGainVsRawDb used a log floor against zero raw error. '
        'Those large negative values are undefined as quality gains and are not used. '
        'Report actual error-to-speech and correlated projection for clean speech instead.',
    acceptedImprovement=False, productChanged=False)
save_json(root / 'diagnostic-summary.json', summary)
text = ['# После 20 000 шагов: причина провала и следующий опыт', '',
    'Завершённый прогон не прошёл ни один полный набор критериев качества. Модель приложения не менялась.', '',
    'В обучении каждая 4-секундная последовательность начиналась с пустого состояния. '
    'Длительная тишина перед речью не входила в этот режим обучения. При проверке одна и та же '
    'чистая запись сильно меняется только из-за предшествующей тишины.', '',
    '| Тишина перед тем же обучающим фрагментом | Ошибка относительно энергии чистой речи, дБ |',
    '|---:|---:|']
for r in prefix:
    text.append(f"| {r['seconds']:.1f} с | {r['cleanErrorToSpeechDb']:.2f} |")
text += ['', 'В этой таблице более отрицательное значение означает меньшую ошибку. '
    'Это не изменение громкости голоса и не отдельное подавление шума.', '',
    'Контрольный сброс только нейросетевой предыстории на первом ненулевом спектральном кадре '
    'резко уменьшает ошибку. Это диагностический обход, а не предложенный VAD или изменение приложения.', '',
    '| Набор | Полный поток после 20k: выигрыш ошибки против raw, дБ | Диагностический cold-start, дБ |',
    '|---|---:|---:|']
for group, values in comparison.items():
    text.append(f"| {group} | {values['completed20000']['eventErrorGainVsRawMedianDb']:.3f} | "
                f"{values['coldCounterfactual']['eventErrorGainVsRawMedianDb']:.3f} |")
text += ['', 'В этой таблице положительное значение означает улучшение полной ошибки. '
    'После обхода состояния выигрыш всего0.09–0.21дБ: полезное удаление кликов под речью ещё не показано.', '',
    'Относительное RMS-различие между обучающим Torch STFT и реальным JS-анализом около2.1e-7. '
    'Для двух проверенных обученных потоков CPU whole/stream различается примерно2.3e-7–5.5e-7, '
    'CPU/GPU—около2e-6. Это не битовое совпадение и не отмена прежнего строгого теста DSP1e-7, '
    'но такие численные отличия не объясняют измеренную крупную зависимость от тишины.', '',
    'Следующий опыт сохраняет модель,данные,потери и полный оптимизатор20k. '
    'Добавлена предыстория0.05–6с:тишина,тихий записанный шум или предыдущая смесь речи/шума. '
    'История обрабатывается без градиентов,потери применяются к текущим4с. '
    '20%случаев сохраняют холодное начало. Нет runtime-сбросов или жёсткого VAD.', '',
    'Десять контрактов исходной модели/контекста прошли;на обученных весах проверен конечный backward '
    'для всех видов предыстории. Максимальное отличие PCM whole/split—1.19e-7 '
    'при заранее заданной численной проверке rtol1e-5/atol1e-6,не битовая эквивалентность.', '',
    f"Короткий корректирующий прогон:[статус]({args.repair.as_posix()}/study-status.json). "
    '2000дополнительных обновлений,контрольные точки20500/21000/22000,LR2e-5. '
    'Подготовленный пул86.77ч пока не используется,чтобы отделить исправление контекста от смены данных.', '',
    'Все120сцен—повторно используемая development-проверка. Ни диагностический обход, '
    'ни новые веса не приняты для приложения. Нужны отдельные проверки новых источников и прослушивание.']
(root / 'report.md').write_text('\n'.join(text) + '\n', encoding='utf-8')
result = json.loads((root / 'evaluation-results.json').read_text())
result['boundary'] = summary['undefinedMetricNote'] + ' Counterfactual exact-zero-prefix state reset only. '
result['acceptedImprovement'] = False
save_json(root / 'evaluation-results.json', result)
print(json.dumps(dict(groups=comparison, repair=str(args.repair)), indent=2))
