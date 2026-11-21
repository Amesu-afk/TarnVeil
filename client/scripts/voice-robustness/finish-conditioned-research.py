"""Freeze factual results of the three fixed experiments, without model promotion."""
import datetime,hashlib,json,shutil
from pathlib import Path
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');repo=Path('D:/RuDiscord_test');scripts=repo/'client/scripts/voice-robustness'
out=base/'voice-conditioned-research-review-20261023';out.mkdir()
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
entries=[]
for folder,label in [('voice-conditioned-residual-v2-20261023','Комплексная поправка относительно входа'),('voice-neural-basis-residual-20261023','Комплексная поправка относительно нейросетевого выхода'),('voice-projective-residual-20261023','Частотное ослабление без изменения фазы')]:
    root=base/folder;quality=load(root/'screen-results.json');body=load(root/'body-results.json');training=load(root/'training-result.json');run=load(root/'screen/component-post/run.json');plan=load(root/'plan-before-training.json')
    assert sha(root/'plan-before-training.json')==training['planSha256'] and run['complete']
    maximum=max(r['frozenPrimaryPcmMaxDifference']for r in run['rows']);assert maximum==0
    entries.append(dict(folder=folder,label=label,quality=quality['summary'],originalGates=quality['gates'],originalGatesPassed=quality['allPassed'],body=body['summary'],additionalGoals=body['additionalGoals'],eligibleForListening=body['eligibleForListening'],baselinePcmMaximumDifference=maximum,
        unchangedControlRecordings=sum(r['changedSamples']==0 for r in run['rows']if r['id'].startswith('clean-')),
        inference=plan['inference'],modelSha256=training['onnxSha256'],resultSha256=sha(root/'screen-results.json'),bodyResultSha256=sha(root/'body-results.json'),trainingResultSha256=sha(root/'training-result.json'),wasmExportCheck=load(root/'wasm-export-checks.json')))
    # Keep the runner and helper exact beside each result; earlier variants already have frozen runners.
    for filename in ['conditioned-residual-features.mjs','score-overlap-decoder.py','score-click-body.py']:
        p=scripts/filename;destination=root/filename
        if not destination.exists():shutil.copyfile(p,destination)
    if folder=='voice-projective-residual-20261023':
        runner=scripts/'run-projective-screen.mjs';assert sha(runner)==run['runnerSha256']
        for name in ['run-projective-screen.mjs','check-projective-wasm.mjs']:shutil.copyfile(scripts/name,root/name)
readiness=load(base/'voice-production-prep-stage2-20261023/release-readiness.json')
productIdentity={name:dict(expected=expected,current=sha(repo/name),matches=expected==sha(repo/name))for name,expected in readiness['sourceSha256'].items()}
sources=load(base/'voice-overlap-general-20261022/input-sources.json');speakers={s['speaker']for s in sources['speech']};assert not speakers&{'p295','p300','p302'}
oracle=load(base/'voice-conditioned-target-oracle-20261023/results.json')
result=dict(savedAtUtc=datetime.datetime.now(datetime.timezone.utc).isoformat(),experiments=entries,oraclePlacementDiagnostic=oracle['summary'],oracleIsNotDeployable=True,
    publicTraining=dict(speechFiles=len(sources['speech']),speakers=len(speakers),noiseFiles=len(sources['noise']),reservedSpeakersUnconsumed=['p295','p300','p302']),
    productSourcesStillMatchVerifiedStage2=productIdentity,shippingModelSha256=sha(repo/'client/smartnet-assets/smartnet-v54-psa.onnx'),
    productTestsReusedOnlyWhenSourcesUnchanged=348,productModifiedThisRound=False,deployed=False,microphoneCaptured=False,privateVoiceTrained=False,
    echo=dict(freshCapturePerformed=False,priorReplayScenarios=27,realAcousticEchoResolved=False,productResearchFilterEnabled=False,stage2ReadinessSha256=sha(base/'voice-production-prep-stage2-20261023/release-readiness.json')),
    scope='Same16 exposed public development scenes/21 eligible events, not three independent holdouts. No accepted audible improvement inferred from metrics. Primary PCM matched saved production artifact exactly in all48 replays. Original and added whole-event gates retained. No publication or app model promotion.')
(out/'results.json').write_text(json.dumps(result,indent=2))
lines=['# Клики поверх речи: проверка обусловленной коррекции, 23 октября 2026','',
'Проверены три фиксированных варианта на одних и тех же 16 известных публичных сценах и 21 событии. Ниже численные результаты; они не заменяют прослушивание и не доказывают качество реального звонка. Исходные ограничения не пересматривались.','',
'| Вариант | Медиана пиков полной ошибки, дБ | Медиана энергии парного воздействия за 130 мс, дБ | Худшие активные 100 мс смеси, дБ | Все исходные ограничения |','| --- | ---: | ---: | ---: | --- |']
for e in entries:lines.append(f"| {e['label']} | {e['quality']['speechClickPeakGainMedianDb']:.4f} | {e['body']['medianPairedEffectRmsGainDb']:.4f} | {e['body']['worstMixed100ms']['errorGainDb']:.4f} | {'Да'if e['originalGatesPassed']else 'Нет'} |")
lines+=['','Положительная величина означает снижение ошибки/парного воздействия; отрицательная — ухудшение. Парное воздействие `f(s+n)-f(s)` включает изменения голоса. Рост ошибки на 100 мс не означает такое же снижение громкости речи. Успех на чистых контролях не заменяет проверку речи с наложением клика.','',
'Первый вариант сохранил 8 чистых контролей побитово, но медианный эффект был нулевым. Диагностика без порога тоже почти не дала полезной поправки: снижение порога не устраняет этот провал. Замена основы комплексной поправки на нейросетевой выход не дала медианного улучшения и увеличила ошибку короткой тихой речи. Третий вариант отдельно проверяет более простую частотную задачу с фиксированными настройками, без серии порогов или выбора контрольной точки.','',
'## Проверка взаимодействия с защитой тихой речи','',
f"Эталонная поправка с недоступной в звонке чистой речью сохранила после защиты {100*oracle['summary']['medianOracleCorrectionSpectralEnergyRetainedFraction']:.4f}% медианной спектральной энергии. Для такого эталона половинная коррекция до защиты дала {oracle['summary']['pre-guard']['medianFullErrorPeakGainDb']:.4f}дБ медианного снижения пика полной ошибки. Это диагностический предел представимости, а не достигнутый шумодав: чистая дорожка использована явно и в реальном звонке неизвестна. Защита тихой речи не объясняет основную часть провала именно этих двух обученных комплексных вариантов. Вывод не распространяется автоматически на все устройства и виды кликов.", '',
'## Воспроизводимость и границы','',
'Контрольная ветка во всех 48 прогонах воспроизвела сохранённую продовую модель, DSP и защиту с максимальным расхождением PCM 0. Проверены признаки Python/JavaScript, экспорт обученных моделей и native ONNX/WASM; проверки пройдены. Они не подтверждают временной бюджет браузера. Фиксированная задержка синтеза 304 отсчёта сохранена. Основная сеть, её память и речевые вероятности не обучались и не заменялись.','',
f"Обучение использовало {len(sources['speech'])} публичных речевых файла, {len(speakers)} диктора и {len(sources['noise'])} шумовых записей. Резервные p295/p300/p302 не использованы. Новый микрофон не захватывался, голос пользователя не использовался в обучении. Новые артефакты находятся на E:. Нейросеть приложения и прод не менялись.", '',
'Подготовленные продуктовые изменения остаются отдельно в `../voice-production-prep-stage2-20261023`: снижение добавляемого комфортного фона и исправление повторного создания screenAudio при неизменных назначениях. Совпадение их исходников с набором, для которого ранее прошли 348 тестов, записано в results.json; повторного объявления акустической готовности нет.','',
'Эхо остаётся незакрытой границей реального тракта: предыдущие 27 публичных replay-сцен и исправление маршрутизации не доказывают устранение задержанного возврата у друга. Исследовательский эхофильтр в продукт не включён.']
(out/'report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8');shutil.copyfile(Path(__file__),out/Path(__file__).name)
print(json.dumps(dict(report=str(out/'report.md'),experiments=[dict(label=e['label'],eligibleForListening=e['eligibleForListening'])for e in entries],productSourcesUnchanged=all(v['matches']for v in productIdentity.values())),indent=2))
