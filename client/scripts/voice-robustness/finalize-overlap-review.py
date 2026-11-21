"""Freeze the completed mechanical-noise studies without promoting a model."""
import argparse
import hashlib
import json
import shutil
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('lab', type=Path)
args = parser.parse_args()
lab = args.lab
scripts = Path(__file__).parent
root = lab/'voice-overlap-review-20261024'
root.mkdir()
load = lambda p: json.loads(p.read_text(encoding='utf-8'))
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
dfroot = lab/'voice-overlap-deepfilter-v2-20261024'
df = load(dfroot/'results.json')
assert df['runSha256'] == sha(dfroot/'run.json') and load(dfroot/'run.json')['complete']
for name in ['deepfilter-offline.mjs', 'deepfilter-offline.test.mjs', 'compare-overlap-deepfilter.mjs', 'score-overlap-deepfilter.py']:
    shutil.copyfile(scripts/name, dfroot/name)
assert sha(dfroot/'compare-overlap-deepfilter.mjs') == load(dfroot/'run.json')['runnerSha256']
assert sha(dfroot/'deepfilter-offline.mjs') == load(dfroot/'run.json')['helperSha256']
assert sha(dfroot/'score-overlap-deepfilter.py') == df['scoreSourceSha256']
trials = []
for folder in ['voice-input-noise-learnability-20261024', 'voice-input-noise-learnability-v2-20261024']:
    p = lab/folder
    plan, result = load(p/'plan-before-training.json'), load(p/'results.json')
    assert sha(p/'train-input-noise-learnability.py') == plan['trainerSha256']
    assert sha(p/'noise-component-model.py') == plan['modelSourceSha256']
    assert sha(p/'input-noise-1200.pt') == result['checkpointSha256']
    assert sha(p/'plan-before-training.json') == result['planSha256']
    cases = load(p/'cases.json')['cases']
    for scene in cases:
        for key in ['input', 'target', 'noise']:
            assert sha(Path(scene[key])) == scene[key+'Sha256']
    trials.append(dict(folder=folder, summary=result['summary'], gates=result['gates'],
                       allLearningGatesPassed=result['allLearningGatesPassed'],
                       checkpointSha256=result['checkpointSha256'], resultsSha256=sha(p/'results.json'),
                       planSha256=sha(p/'plan-before-training.json'),
                       trainingScenes=sum(s['split']=='train' for s in cases),
                       developmentScenes=sum(s['split']=='development' for s in cases)))
    text = ['# Оценка физической примеси мыши и клавиатуры до SmartNet', '',
            'Фиксированный пилот: 1200 шагов, конечная модель без выбора лучшего снимка. 48 учебных сцен (32 наложения мыши/клавиатуры и 16 контролей), 24 уже известных development-сцены. Источники чистой речи и семейства записей разделены по исходному манифесту. Проверены SHA-256 всех входов и целей.', '',
            'На входе оценщика только сырая спектрограмма с причинной нормировкой признаков. Цель обучения — исходная шумовая дорожка. Точный голос, исходный шум и метки событий при обработке не доступны. Модель выдаёт комплексную оценку шума; общее приглушение кадра не используется.', '',
            '| Часть | Fit оценки настоящего шума, медиана | Мышь | Клавиатура |',
            '| --- | ---: | ---: | ---: |']
    for split in ['train','development']:
        s = result['summary'][split]
        text.append(f"| {split} | {s['medianNoiseFitGainDb']:.3f} дБ | {s['mouseMedianNoiseFitGainDb']:.3f} дБ | {s['keyboardMedianNoiseFitGainDb']:.3f} дБ |")
    text += ['', 'Плюс — меньшая ошибка оценки физического шума относительно нулевого предсказания, до основной модели. Это не уровень удаления кликов после SmartNet и не оценка слышимого качества.', '',
             f"Худший clean-контроль development: RMS ошибочной оценки шума относительно исходного чистого сигнала {result['summary']['development']['worstCleanCorrectionToRawRmsDb']:.2f} дБ. Это утечка голоса в предсказанный шум; число не является изменением громкости речи. Для diagnostic preprocessed WAV вычтена половина оценки.", '',
             'Обучаемость и сохранность голоса не прошли заранее заданные пороги. Нулевые входы точны. Ни ONNX, ни приложение не обновлены. Слабый общий fit и ошибку на чистом голосе нельзя выдавать за улучшение подавления кликов. Полный каскад после SmartNet не запускается, поскольку первый обязательный этап уже провален.', '',
             'Разметка и усиленные event-веса второго варианта используются только при обучении; выдавать их за доступный реальный детектор нельзя. Оба пилота используют одни и те же известные данные, не два независимых теста. Голос пользователя, физический микрофон, шёпот, чужая речь и акустический AEC не проверялись.']
    (p/'report.md').write_text('\n'.join(text)+'\n', encoding='utf-8')
invalid = lab/'voice-overlap-deepfilter-20261024'
if invalid.exists():
    (invalid/'INVALID-ALIGNMENT.json').write_text(json.dumps(dict(valid=False, reason='Native0dB bypass skips1440samples of enabled-model processing. Interrupted outputs aligned only by896-sample Worklet queue are invalid and never scored.', replacement=str(dfroot)), indent=2), encoding='utf-8')
result = dict(date='2026-10-24', focus='Mouse and keyboard sounds overlapping speech',
              deepfilterResultsSha256=sha(dfroot/'results.json'), deepfilterGates=df['gates'], trials=trials,
              acceptedOverlapImprovement=False, productionChanged=False, captureStarted=False,
              currentModelSha256=sha(Path('client/smartnet-assets/smartnet-v54-clicks-v1.onnx')),
              boundary='Completed negative research iteration. No automatic promotion, no physical or listening acceptance. Existing reserved speakers were not consumed.')
assert result['currentModelSha256'] == '622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13'
(root/'results.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
shutil.copyfile(Path(__file__),root/Path(__file__).name)
lines = ['# Клики мыши и клавиатура поверх речи — 24 октября 2026', '',
         'Принятого исправления на этом этапе нет. Текущий SmartNet оставлен без изменений.', '',
         'Идея: оценивать физическую шумовую примесь перед основной моделью и вычитать только эту оценку. Это позволяет проверять фактический источник шума напрямую, вместо угадывания нелинейной разности двух обработанных голосов. Такая модель также может ошибочно принять согласную за клик; поэтому чистые и тихие голоса — обязательный контроль.', '',
         '## Что проверено', '',
         '- Поставляемый DFN3 отдельно на 68 уже известных сценах против нынешнего repair1600+защита пауз. При корректном фиксированном выравнивании он не прошёл ни один из пяти критериев; замена на него не обоснована.',
         '- Два небольших варианта прямого оценщика шума, каждый на тех же 48 учебных/24 development-сценах с мышью и клавиатурой. Обычный и усиленный event-loss не прошли ни fit, ни сохранность голоса; ноль оставался точным.',
         '- Три проверки офлайнового DFN подтверждают разную задержку bypass/включённого режима, точное совпадение Worklet/прямого WASM, сохранность неполного хвоста и отказ на нечисловых входах. Это проверки стенда, не качества звука.', '',
         '## Что это означает', '',
         'Дополнительный маленький оценщик в проверенной форме ещё не умеет надёжно отделять механический звук от голоса. Усилить общий гейт или безусловно включить второй шумодав означало бы пропустить обнаруженное повреждение речи.', '',
         'Следующая содержательная гипотеза — менять разделение внутри основной SmartNet, используя пары «чистая речь / та же речь с мышью или клавиатурой», отдельный вес реальных событий и трудные чистые согласные как отрицательные примеры. Это предложение следующего опыта, не результат и не обещание полного удаления. Нужен заранее заданный общий порог по кликам и коротким речевым окнам, затем одинаково усиленные A/B и только после этого интеграция.', '',
         '## Файлы', '',
         f'- DFN3, все регрессии и четыре набора WAV: [{dfroot.name}/report.md](../{dfroot.name}/report.md).',
         f'- Первый оценщик: [{trials[0]["folder"]}/report.md](../{trials[0]["folder"]}/report.md).',
         f'- Event-balanced оценщик: [{trials[1]["folder"]}/report.md](../{trials[1]["folder"]}/report.md).', '',
         'Результаты на E:. Новый микрофон не включался, голос пользователя не обучался, приложение и прод не менялись. Прерванная первая DFN-папка явно помечена INVALID-ALIGNMENT и не входит в выводы.']
(root/'report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
print(json.dumps(dict(report=str(root/'report.md'), acceptedOverlapImprovement=False, trials=len(trials)),indent=2))
