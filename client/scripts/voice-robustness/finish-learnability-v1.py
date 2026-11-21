"""Freeze the first implementation stage, keeping learning failures explicit."""
import datetime,hashlib,json,re,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-learnability-v1-20261023';scripts=Path(__file__).parent
assert not(root/'report.md').exists()
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();db=lambda v:float(20*np.log10(max(float(v),1e-20)));rms=lambda x:float(np.sqrt(np.mean(np.asarray(x,dtype='float64')**2)))
learning=load(root/'learnability-results.json');runtime=load(root/'runtime-contract-checks.json');data=load(root/'data-contract-checks.json');prep=load(root/'preparation.json');onsets=load(root/'matched-onset-results.json');events=load(root/'event-learning-diagnostic.json');train=load(root/'training-result.json');plan=load(root/'plan-before-training.json')
assert sha(root/'projection-3000.pt')==train['checkpointSha256']and sha(root/'projection-3000.onnx')==train['onnxSha256']and sha(root/'plan-before-training.json')==train['planSha256']
assert runtime['modelSha256']==train['onnxSha256']
run=load(root/'onset-screen/component-post/run.json');assert run['complete']and all(r['frozenPrimaryPcmMaxDifference']==0 for r in run['rows'])
current_runner=scripts/'run-projective-screen.mjs';assert sha(current_runner)==run['runnerSha256']
manifest=load(root/'onset-screen/cases.json');legacy_clean=[]
for scene in manifest['cases']:
    ident=scene['id'];record=next(r for r in run['rows']if r['id']==ident);candidate=root/'onset-screen/component-post'/(ident+'.wav');assert sha(candidate)==record['sha256']
    a,sr=sf.read(scene['baselineFile'],dtype='float64');b,bsr=sf.read(candidate,dtype='float64');s,ssr=sf.read(scene['target'],dtype='float64');assert sr==bsr==ssr==48000
    gains=[]
    for at in range(144000,336000,4800):
        sl=slice(at,at+4800);gains.append(db(rms((a-s)[sl]))-db(rms((b-s)[sl])))
    sl=slice(144000,336000);legacy_clean.append(dict(id=ident,wholeSourceErrorGainDb=db(rms((a-s)[sl]))-db(rms((b-s)[sl])),worst100msErrorGainDb=min(gains)))
legacy=dict(cleanWorstWholeErrorGainDb=min(r['wholeSourceErrorGainDb']for r in legacy_clean),cleanWorst100msErrorGainDb=min(r['worst100msErrorGainDb']for r in legacy_clean))
legacy['cleanWholePassed']=legacy['cleanWorstWholeErrorGainDb']>=-.2;legacy['clean100msPassed']=legacy['cleanWorst100msErrorGainDb']>=-1
wave_onsets={split:min(r['first100msRmsLevelChangeDb']for r in learning['rows']if r['split']==split and r['kind']=='control')for split in ['train','validation']}
kit=load(base/'voice-production-prep-stage2-20261023/release-readiness.json');product_sources={p:sha(Path('D:/RuDiscord_test')/p)==expected for p,expected in kit['sourceSha256'].items()};assert all(product_sources.values())
shipping=sha(Path('D:/RuDiscord_test/client/smartnet-assets/smartnet-v54-psa.onnx'));assert shipping==train['runtimeMainModelSha256']
evidence_files=['preparation.json','data-contract-checks.json','plan-before-training.json','training-result.json','learnability-results.json','runtime-contract-checks.json','matched-onset-results.json','event-learning-diagnostic.json','coverage-extension-check.json','EVALUATION-WRITE-STOP.json']
result=dict(savedAtUtc=datetime.datetime.now(datetime.timezone.utc).isoformat(),data=prep,actualUsedSources=data,learningSummary=learning['summary'],learningGates=learning['gates'],allLearningGatesPassed=learning['allLearningGatesPassed'],runtimeContract=runtime,
    samePreviouslyFailingControl=next(r for r in onsets['rows']if r['id']=='clean-p270-a18'),matched8CleanLegacyGates=legacy,waveOnsetInspection=wave_onsets,eventDiagnostic=events['summary'],
    modelSha256=train['onnxSha256'],shippingModelSha256=shipping,productSourcesUnchanged=product_sources,
    evidence=[dict(file=p,sha256=sha(root/p))for p in evidence_files],
    modelPromoted=False,productionModified=False,newCapture=False,privateTraining=False,acceptedClickImprovement=False,
    scope='First-stage implementation only. Source grouping, independent levels and zero-mask contract fixed; same-size head trained once for3000 steps. Learning/generalization/legacy speech criteria remain failed. Eight matched old clean controls are diagnostic, not new holdout. No threshold adjustment or checkpoint selection.')
(root/'stage-result.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
fixed=result['samePreviouslyFailingControl'];zero=runtime['zeroInput']
report=f'''**Первый этап исправления обучения шумодава — 23 октября 2026**

Исправлены группировка источников, независимые уровни голоса и клика и цель безопасной маски на тишине. Выполнен один заранее объявленный эксперимент на маленьком фиксированном наборе. Ошибка дрейфа на точном нуле устранена в этом прототипе. Проверки обучаемости и сохранения речи в целом ещё не пройдены; нового принятого подавления кликов под речью нет. Прод и поставляемая модель не изменены.

**Данные и проверка контрактов**

Исключены3 записи семьи `bigsoundbank:macbook-trackpad`. Каноническая семья объединяет варианты с/без `Pro`, разные имена файлов и URL; ESC/Freesound сводятся к исходному ID; AudioSet ID сохраняет регистр. Неизвестные или противоречащие ID завершают подготовку ошибкой. Исторический генератор `extend_click_coverage.py` также исправлен: теперь он отказывается заново строить старое расширение с пересекающейся семьёй, явно показывая отсутствие независимых тачпадов. Прежние наборы и результаты не переписаны.

Доступный обучающий пул —{prep['trainSpeechFiles']} речевых файлов{prep['trainSpeakers']} дикторов и{prep['trainNoiseFiles']} шумовых файлов{prep['trainNoiseFamilies']} семей. Внутренняя проверка выделена по другим8 дикторам и8 семьям. Сам маленький опыт реально использовал{data['actualTinyTrainingSpeechSpeakers']} обучающих дикторов и{data['actualTinyTrainingNoiseFamilies']} семей шума; проверка —{data['actualTinyValidationSpeechSpeakers']} дикторов и{data['actualTinyValidationNoiseFamilies']} семей. Проверены SHA-256 всех144 WAV. Пересечений объявленных семей/дикторов между двумя частями нет. Это не удостоверяет физические экземпляры устройств или непересечение с исходным обучением v54.

Фиксированный обучающий набор:16 наложений,8 чистых голосов,4 шумовых контроля и4 нулевых. Последние нулевые файлы математически одинаковы, что явно учтено: это отрицательные контроли, не независимые акустические записи. Внутренняя проверка —16 сцен. Голос задаётся отдельно по RMS(−24/−42 дБFS), клик — по пику(−26/−34/−42/−50 дБFS). Изменение одного не меняет второй. Используются нулевые префиксы0,1/1/3/6 с; короткий шум не зацикливается. Все данные публичные, естественного шёпота и независимых тачпадов в этом опыте нет; эти пробелы остаются открытыми.

Перед запуском прошли11 проверок: групповое пересечение MacBook, ESC/Freesound, регистр AudioSet, ошибочные ID, независимое масштабирование, ограничение усиления и ненулевой градиент неправильной маски на нулевом входе. Отдельный интеграционный rebuild-check старого расширителя также прошёл: он сообщает `trackpad=0, mouse=64` и не создаёт старый ошибочный набор.

**Изменение обучения**

Архитектура вспомогательной сети осталась той же,275985 параметров. Она инициализирована заново, без переноса весов из модели с пересечением семей. Основная v54, её память и защита тихой речи сохранены. Учебная последовательность разворачивается целиком на11 с(10 с сцены и1 с flush), без сброса вспомогательной памяти внутри. Цель маски содержит равномерный штраф отрицательных/нулевых участков, который действует даже при нулевой мощности звука. Фактическая формула маски одинакова при обучении и выводе; сила0,5 и мёртвая зона0,1 зафиксированы до запуска.

Использованы3000 шагов и одна конечная контрольная точка; выбор порогов или лучшего checkpoint не выполнялся. Во время записи итогового JSON обнаружился неподдерживаемый NumPy boolean. Конечные веса уже были сохранены и SHA-проверены; повторена только та же итоговая оценка, без оптимизатора. Исполненный исходник до исправления и журнал ошибки сохранены рядом с отдельным скриптом восстановления.

**Подтверждённое исправление тишины**

В потоковом WASM на12 с точного нуля максимальная предсказанная доля удаления —{zero['maximumPredictedRemovalFraction']:.6f}, ниже мёртвой зоны0,1. Число частотных отсчётов с реально включённым дополнительным подавлением —{zero['appliedBins']}. Python/JavaScript-признаки совпали до{runtime['pythonJavascriptFeatureMaxDifference']:.9f}, native ONNX/WASM-логиты —до{runtime['nativeOnnxVsWasmLogitsMaxDifference']:.9f}; reset точен. Это проверка контракта, не производительности настоящего браузера.

На той же прежней проблемной записи `clean-p270-a18`, через исходные WASM/DSP/защиту тихой речи, ослабление первых100 мс относительно продовой базы изменилось с{fixed['oldFirst100msRmsLevelChangeDb']:.3f} до{fixed['newFirst100msRmsLevelChangeDb']:.3f} дБ. Это исправление конкретного речевого старта относительно отклонённого эксперимента, не улучшение речи сверх прода. На всех8 matched-контролях контрольная ветка воспроизвела сохранённую продовую базу с максимальным расхождением PCM0.

**Почему модель пока не принята**

| Проверка | Обучающий набор | Внутренняя проверка |
| --- | ---: | ---: |
| Медианный выигрыш точности поправки относительно допустимой эталонной, дБ | {learning['summary']['train']['medianOracleFitGainDb']:.3f} | {learning['summary']['validation']['medianOracleFitGainDb']:.3f} |
| Медианное изменение ошибки известной речи в области130 мс клика, дБ | {events['summary']['train']['fullErrorRmsGainDb']:.3f} | {events['summary']['validation']['fullErrorRmsGainDb']:.3f} |
| Результат эталонной ограниченной маски в той же области, дБ | {events['summary']['train']['oracleFullErrorRmsGainDb']:.3f} | {events['summary']['validation']['oracleFullErrorRmsGainDb']:.3f} |
| Худшее ослабление первых100 мс чистой речи до quiet guard, дБ | {learning['summary']['train']['worstCleanFirst100msSpectralGainDb']:.3f} | {learning['summary']['validation']['worstCleanFirst100msSpectralGainDb']:.3f} |

Положительный выигрыш означает снижение ошибки; отрицательный — ухудшение. Ошибка известной речи содержит одновременно остаток помехи и изменение голоса. Величина fit описывает совпадение с заданной эталонной поправкой, а не громкость клика. Средний training loss уменьшился, но заданная обучаемость поправки не подтверждена. Новые validation-голоса также выявили оставшееся ослабление речевого старта сильнее допуска1 дБ.

На8 старых чистых контролях через весь тракт исходные охранные проверки тоже не пройдены: худшее изменение общей ошибки —{legacy['cleanWorstWholeErrorGainDb']:.3f} дБ,100 мс —{legacy['cleanWorst100msErrorGainDb']:.3f} дБ при прежних пределах−0,2/−1 дБ. Эти числа не равны потере громкости на ту же величину; таблица matched-onset-results.json отдельно показывает фактическое изменение уровня. Сохранение начала одной дорожки не заменяет сохранение всей речи.

Эталонная реальная маска с ограничением усиления0,5..1 дала лишь около0,29–0,71 дБ медианного снижения полной ошибки в фиксированных областях кликов этих новых смесей. Это диагностический результат именно выбранного эталона и ограничений, не доказанный универсальный предел реконструкции. Он вместе с провалом fit не оправдывает расширение этого конкретного обучения до большого запуска. Все исходные качественные ограничения сохранены; результат не превращён в успех другим окном или нормировкой.

Следующий технический рубеж — разобраться с целью и формой реконструкции на маленьком наборе: сначала проверить полезность доступного эталона, затем возможность его выучить, отдельно контролируя отрицательные речевые частоты и нулевые участки. После этого имеет смысл согласованное сравнение с имеющимся DFN3 и более широкое обучение. Внутренняя validation-часть уже использована и при последующих итерациях считается известной; резервные p295/p300/p302 не открывались.

Все новые WAV, веса и отчёты находятся наE:. Нового захвата микрофона и обучения на голосе пользователя не было. Подготовленные раньше продуктовые исправления не затронуты. Исследовательский эхофильтр не включался; проверка реального эха остаётся отдельной задачей.
'''
report=re.sub(r'(?<=[А-Яа-яЁё])(?=\d)|(?<=\d)(?=[А-Яа-яЁё])',' ',report)
(root/'report.md').write_text(report,encoding='utf-8')
for name in ['run-projective-screen.mjs','check-learnability-runtime.mjs','extend_click_coverage.py']:
    shutil.copyfile(scripts/name,root/name)
shutil.copyfile(scripts/'train-learnability-v1.py',root/'trainer-json-fix-for-future-runs.py');shutil.copyfile(Path(__file__),root/Path(__file__).name)
(root/'final-verification.json').write_text(json.dumps(dict(reportSha256=sha(root/'report.md'),stageResultSha256=sha(root/'stage-result.json'),allSavedEvidenceHashesVerified=True,productSourcesUnchanged=product_sources,shippingModelSha256=shipping,totalArtifactBytes=sum(p.stat().st_size for p in root.rglob('*')if p.is_file())),indent=2),encoding='utf-8')
print(json.dumps(dict(report=str(root/'report.md'),legacyClean=legacy,matchedPreviouslyFailingOnset=fixed,learningGates=learning['gates'],zeroSafe=runtime['zeroSafe'],productSourcesUnchanged=all(product_sources.values())),indent=2))
