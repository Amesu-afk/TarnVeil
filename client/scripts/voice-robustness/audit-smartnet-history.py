"""Index existing experiment evidence and distinguish it from new acceptance."""
import argparse
import hashlib
import json
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('lab', type=Path)
parser.add_argument('output', type=Path)
args = parser.parse_args()
lab, root = args.lab, args.output
repo = Path(__file__).resolve().parents[3]
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
load = lambda p: json.loads(p.read_text(encoding='utf-8-sig'))
root.mkdir()
locations = [lab, repo/'output', repo/'output/playwright', repo/'smartnet/experiments']
catalog = []
for location in locations:
    for folder in sorted(location.iterdir()):
        if not folder.is_dir() or folder == root:
            continue
        if location != repo/'smartnet/experiments' and not any(k in folder.name.lower() for k in ['smart', 'voice', 'click', 'denoise']):
            continue
        files = []
        for p in sorted(folder.iterdir()):
            if not p.is_file() or p.suffix.lower() not in ['.json', '.md']:
                continue
            entry = dict(name=p.name, bytes=p.stat().st_size, sha256=sha(p))
            if p.suffix.lower() == '.md':
                entry['title'] = next((s.strip().lstrip('#* ') for s in p.read_text(encoding='utf-8-sig').splitlines() if s.strip()), '')
            elif p.stat().st_size < 2*1024**2:
                try:
                    data = load(p)
                    if isinstance(data, dict):
                        entry['keys'] = list(data)
                        for key in ['steps', 'snapshots', 'architectureChanged', 'trainableNames', 'gates', 'allGatesPassed', 'allLearningGatesPassed', 'modelPromoted', 'acceptedImprovement', 'productionChanged', 'boundary']:
                            if key in data:
                                entry[key] = data[key]
                except (ValueError, UnicodeError) as e:
                    entry['readError'] = str(e)
            files.append(entry)
        catalog.append(dict(path=str(folder), files=files))

evidence = [
    ('Август: размер модели, реалистичный SNR, комнаты, hard mining, фаза и короткая сетка', repo/'client/src/lib/audio/smartnet.ts',
     'История v0→v33→v54 уже включает рост до8.5M, комнатные импульсы, сложные наложения, фазочувствительную цель и подкадры. Исторические результаты и отзывы в исходнике не являются новой проверкой на устройствах.'),
    ('Остаточная поправка и inpainting v1.1', Path('E:/TarnVeil_GTCRN_Training/smartnet/runs/smartnet-v11-residual-pack1-20260803-175440'),
     'Ранний обученный вариант существовал; архивная память сообщает малый выигрыш. Каталог проверяется на наличие, акустическое качество заново не подтверждается.'),
    ('Подсказки клавиатуры/мыши', repo/'smartnet/experiments/event_conditioned/README.md',
     'Адаптер с event_hint, потерянными/ложными подсказками и jitter уже реализовывался; это тоже не новая идея.'),
    ('Тихий вход, нормировка признаков, balanced/wave-tail/bin-guard/V5', repo/'smartnet/demo/quiet-input-experiment.md',
     'Помогали отдельным тихим сценам, но оставались ухудшения речи/мыши. Простой подъём силы и времени обучения не давал общего выигрыша.'),
    ('Полное обучение, декодер, маска, device-adapt, complex/time refiner', repo/'output/playwright/smart-mouse-finish-2026-10-05/REPORT.md',
     'All-1000/4000, decoder, mask/refiner и несколько целей уже проверялись. Малые движения метрик без слышимого преимущества отклонялись.'),
    ('Ошибочный компонентный loss', repo/'output/playwright/smart-mouse-finish-2026-10-05/REPORT.md',
     'Маска y/x применённая к двум источникам штрафовала даже точный чистый выход. Дефект обнаружен раньше; нельзя снова объявлять его новой причиной.'),
    ('Идеальное время события, Hann/размазывание/полосовое ослабление', repo/'output/playwright/smart-method-diagnosis-2026-10-08/REPORT.md',
     'Даже точная метка времени не делала выбранные действия приемлемыми. Детектор и удаление шума — две разные проверки.'),
    ('Тихая речь, burst/phase/gain guards, шумовой базис', repo/'output/playwright/smart-three-blockers-2026-10-09/REPORT.md',
     'Автоматические и принудительные коррекции повреждали часть речи; отключение gain/защиты не принято.'),
    ('Эхо по опорной дорожке и защита double-talk', repo/'output/voice-chain-20261019/report.md',
     'Известная outgoing-дорожка полезна для эха. Это отдельная ветка, не доказательство отделения мыши без опорного сигнала.'),
    ('Защита тихой речи после эхофильтра', repo/'output/voice-quiet-20261019/report.md',
     'Сохранность речи и цифровые replay-проверки не удостоверяют физический AEC и не решили клики поверх речи.'),
    ('Энкодер, quiet repair, две teacher-сети', repo/'output/voice-quiet-click-repair-v2-20261021/report.md',
     'Repair1600 существенно улучшил тихие паузы. Старые отчёты правильно сохраняют провалы старых критериев; позднее принятие model+pause не отменяет их.'),
    ('Предсигмоидный logit-loss', lab/'voice-click-logit-20261022/selection.json',
     'Насыщение gain и loss до sigmoid уже проверялись. Цель была нулевой gain на шуме и сохранение teacher-logit на голосе/foreground; исходный экран не пройден.'),
    ('Дообучение декодера и всей основной сети на overlap', lab/'voice-overlap-decoder-20261022/plan-before-training.json',
     'Декодер/маска обучались к teacher на отдельно чистой речи с сильными якорями256/128. В general/run-v2 обучались также энкодер и память. Пересказ «обучить на парах» повторяет сделанное.'),
    ('Пять отводов, отсчётные маски, AR и detector duck', lab/'voice-overlap-investigation-20261023/report.md',
     '11 аудиовариантов не приняты. Уменьшение входа не гарантирует уменьшение выхода нелинейной сети; распознанный клик не разрешает приглушить всю речь.'),
    ('Состояние на нуле, данные, источник/семейство, уровни', lab/'voice-deep-analysis-20261023/analysis.md',
     'Обнаружены дрейф маски на нуле и пересечение MacBook-trackpad. Исправленный source split уже существует; старая выборка является development, естественный шёпот не покрыт.'),
    ('Малый фиксированный learnability-набор и oracle', lab/'voice-learnability-v1-20261023/report.md',
     '32/16 сцен, полная память, нулевые контроли и явная допустимая цель не дали требуемого fit. Рост числа шагов сам по себе не обоснован.'),
    ('Временная реконструкция, текущий базис, градиенты, curriculum', lab/'voice-wave-reconstruction-review-20261023/report.md',
     'Четыре4000-step варианта не выучили общую поправку. Fit одного noise-only окна не принят за общий результат.'),
    ('Что действительно принято и поставляется', lab/'smartnet-pause-production-20261024/report.md',
     'Локальная текущая модель repair1600 под именем smartnet-v54-clicks-v1 плюс generic speech-protected pause attenuation. Поздний отчёт о выкладке — архивное свидетельство; новый live-prod аудит не выполняется.'),
    ('DFN3 и физический шум мыши/клавиатуры', lab/'voice-overlap-review-20261024/report.md',
     '68 известных DFN-сцен и два пилота48/24 не прошли качество/fit. Первая прерванная DFN-папка имеет неверное выравнивание и помечена INVALID.'),
]
rows = []
for title, path, finding in evidence:
    rows.append(dict(title=title, path=str(path), exists=path.exists(), sha256=sha(path) if path.is_file() else None, finding=finding))
assert all(r['exists'] for r in rows), [r for r in rows if not r['exists']]
model = repo/'client/smartnet-assets/smartnet-v54-clicks-v1.onnx'
current = dict(name='smartnet-v54-clicks-v1', sha256=sha(model))
assert current['sha256'] == '622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13'
full_plan = load(lab/'voice-overlap-general-20261022/run-v2/plan-before-training.json')
assert any(n.startswith('recurrent.') for n in full_plan['trainableNames'])
assert any(n.startswith('encoder') for n in full_plan['trainableNames'])
logit_plan = load(lab/'voice-click-logit-20261022/selection.json')
assert logit_plan['logitLoss']
result = dict(date='2026-10-24', current=current, directoryCount=len(catalog), trainingProjectRunDirectoryCount=len(list(Path('E:/TarnVeil_GTCRN_Training/smartnet/runs').iterdir())),
              directoryCountIsNotIndependentExperimentCount=True, evidence=rows, catalog=catalog,
              interpretation='Catalog hashes documents/metadata; it does not rerun every model or certify historical quality. Old production claims are dated, and old closed sets may since have become development.',
              nextHypothesis='If the available per-bin attenuation oracle helps on the current72 mouse/keyboard scenes, compare direct continuous phase-sensitive attenuation-logit targets with the old coarse zero-noise/teacher-foreground logit objective. First verify exact current baseline/guard and learnability; stop on failed controls. This combines existing pieces into one controlled diagnostic, not an entirely new family of denoisers.')
(root/'inventory.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
lines = ['# Что уже делали с шумоподавлением TarnVeil', '',
         'Проверка архивов 24 октября 2026. Обобщение по исходникам, планам, результатам и сохранённым отчётам; все модели заново не переобучались и физические записи не захватывались.', '',
         f"Проиндексировано {len(catalog)} каталогов артефактов. Это не число независимых экспериментов: сюда входят повторные браузерные прогоны, инфраструктурные проверки и повторно использованные данные. В training-проекте {result['trainingProjectRunDirectoryCount']} каталогов, также не независимых акустических испытаний.", '',
         f"Текущая локальная модель: `{current['name']}`, SHA-256 `{current['sha256']}`. Штатный SmartNet использует protect12-bounded-v1 и pauseSuppression. Новый live-прод/устройство этим аудитом не проверены.", '',
         '| Направление | Что уже установлено | Источник |', '| --- | --- | --- |']
for r in rows:
    lines.append(f"| {r['title']} | {r['finding']} | [{Path(r['path']).name}]({r['path'].replace(chr(92), '/')}) |")
lines += ['', '## Вывод для следующего опыта', '',
          'Моё прежнее предложение «дообучить SmartNet на парах с кликами» было слишком общим: это уже делалось. Аналогично, отдельный детектор, предсигмоидный loss, больше шагов и дополнительная маленькая сеть сами по себе новыми подходами не являются.', '',
          'Есть конкретная ещё не подтверждённая разница для узкой диагностики: старый logit-loss учил нулевой gain на шуме, одновременно привязывая foreground смеси к прежнему выходу. Можно сначала проверить допустимую непрерывную фазочувствительную цель gain именно на текущей сетке, затем учить её до sigmoid на фиксированных парных сценах с сохранённой полной историей основной сети. Это не обещание улучшения: если сам oracle не проходит или малый набор не обучается, большой запуск не нужен.', '',
          'Границы остаются прежними: чистая/тихая речь, короткие согласные, вся область клика и худшие окна; успех на среднем показателе и сохранение речи у нейтрального фильтра недостаточны. Закрытых p295/p300/p302 не открывать. Принятый результат требует отдельного streaming WASM, runtime и согласованного A/B. Новое обучение или выкладку этот каталог сам по себе не выполняет.', '',
          'Полный список документов с контрольными суммами и ключами планов — inventory.json. История с последующим исправлением не переписана: отклонённые, невалидные и неполные прогоны сохранены.']
(root/'report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
print(json.dumps(dict(report=str(root/'report.md'), indexedDirectories=len(catalog), evidenceDocuments=len(rows), current=current),indent=2))
