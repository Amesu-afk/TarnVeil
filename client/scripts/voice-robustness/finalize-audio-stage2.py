"""Package the reviewed product subset and explicit unresolved click/echo evidence."""
import datetime,hashlib,json,shutil,subprocess
from pathlib import Path
import numpy as np
import soundfile as sf
repo=Path('D:/RuDiscord_test');base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-production-prep-stage2-20261023'
load=lambda p:json.loads(p.read_text(encoding='utf-8-sig'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
tests=load(root/'audio-tests-final.json');assert tests['success']and tests['numFailedTests']==0 and tests['numPassedTests']==348
browser=load(base/'voice-production-prep-20261023/browser-check/result.json')
assert browser['passed']and browser['sourceSha256']==sha(repo/'client/src/lib/audio/comfortNoise.ts')
echo=load(base/'voice-echo-recheck-20261023/results.json');parity=load(base/'voice-echo-recheck-20261023/archive-parity.json');physical=load(base/'voice-echo-recheck-20261023/saved-physical-evidence.json')
assert parity['rawParityCases']==21 and echo['summary']['scenes']==27 and echo['summary']['noEchoExact']
tail=base/'voice-noise-component-tail-post-20261023';restricted=base/'voice-noise-component-tail-restricted-20261023'
tail_score=load(tail/'screen-results.json');tail_body=load(tail/'body-results.json');restricted_score=load(restricted/'screen-results.json');restricted_body=load(restricted/'body-results.json')
assert not tail_body['eligibleForListening']and not restricted_body['eligibleForListening']
feedback=load(base/'voice-component-listening-feedback-20261023/results.json');assert not feedback['audibleBenefitAccepted']
worst=tail_body['summary']['worstMixed100ms'];scene=next(s for s in load(tail/'screen/cases.json')['cases']if s['id']==worst['id'])
read=lambda p:sf.read(p,dtype='float64')[0]
a=read(scene['baselineFile']);b=read(tail/'screen/component-post'/(scene['id']+'.wav'));target=read(scene['target'])
old_gate=np.fromfile(base/'voice-noise-component-post-20261023/component-cache'/(scene['id']+'-gate.f32'),dtype='float32');new_gate=np.fromfile(scene['gateFile'],dtype='float32')
lo=round(worst['start']*48000);hi=lo+4800;added=np.maximum((b[lo:hi]-target[lo:hi])**2-(a[lo:hi]-target[lo:hi])**2,0)
new_only=(new_gate[lo:hi]>0)&(old_gate[lo:hi]==0)
activation=dict(worstWindow=worst,newOnlySamples=int(new_only.sum()),positiveAddedErrorShareOnNewOnly=float(added[new_only].sum()/max(float(added.sum()),1e-30)),
    interpretation='Locates the error in newly enabled samples; not an isolated causal comparison of training objective and gating. The restricted branch separately removes this new-only activation after the bounded correction.')
(tail/'activation-diagnostic.json').write_text(json.dumps(activation,indent=2))
files=['client/src/lib/audio/comfortNoise.ts','client/src/lib/audio/comfortNoise.test.ts','client/src/lib/net/tarnMediaTransport.ts','client/src/lib/net/tarnMediaTransport.test.ts']
git=['git','-c','safe.directory=D:/RuDiscord_test','-c','core.fsmonitor=false'];patch=subprocess.run(git+['diff','--binary','--']+files,cwd=repo,capture_output=True,check=True).stdout
(root/'product-only.patch').write_bytes(patch);snap=root/'source-snapshot';snap.mkdir()
for name in files:
    path=snap/name;path.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(repo/name,path)
model=repo/'client/smartnet-assets/smartnet-v54-psa.onnx';assert sha(model)=='37009b8639e3e1eb65d065b4b93e4053bf59485e8baed4e5afe50b4b8cdff5ce'
worker=[]
for name in ['smartnetWorker-B0zfaTob.js','smartnetWorklet-2j5Wy0Ie.js']:
    built=root/'web-build/assets'/name;assert sha(built)==sha(base/'voice-production-ab-20261023/production-assets'/name);worker.append(dict(name=name,sha256=sha(built)))
record=dict(savedAtUtc=datetime.datetime.now(datetime.timezone.utc).isoformat(),
    preparedProductChanges=['SmartNet-only additive comfort floor minus12dB','Stable screenAudio route kept across unchanged assignment snapshots; changed owners/sources still replace it'],
    sourceSha256={n:sha(repo/n)for n in files},patchSha256=sha(root/'product-only.patch'),buildIndexSha256=sha(root/'web-build/index.html'),
    checks=dict(audioTestsPassed=tests['numPassedTests'],typecheckPassed=True,changedFilesEslintPassed=True,productionViteBuildPassed=True,
        priorComfortBrowserCheckStillApplies=browser['sourceSha256']==sha(repo/'client/src/lib/audio/comfortNoise.ts'),unchangedPrimaryRuntime=worker,
        screenAudioRegressionFailedBeforeFix=True,screenAudioAndMicrophoneStableAssignmentTestsPassed=True,selfDownlinkIgnoredTestsPassed=True,
        changedAssignmentReplacementTestsPassed=True,AecRequestedAcrossSmartNetAndFallbackTestsPassed=True),
    echo=dict(rawReplaySummary=echo['summary'],archivedRawParityCases=21,rawStageMedianReductionDb=parity['rawStageMedianErrorReductionDb'],
        savedPhysicalEvidence=physical,researchFilterImportedByProduct=False,originalFriendCallCauseConfirmed=False,realAcousticEchoResolved=False),
    clicks=dict(tailModel=tail_score['summary'],tailBody=tail_body['summary'],restrictedModel=restricted_score['summary'],restrictedBody=restricted_body['summary'],
        activationDiagnostic=activation,newListeningExamplesGenerated=False,eligibleForDefault=False),
    shippingModelSha256=sha(model),newModelPromoted=False,echoPrototypeEnabled=False,siteDeployed=False,
    newMicrophoneCapture=False,privateVoiceTraining=False)
(root/'release-readiness.json').write_text(json.dumps(record,indent=2))
report=f'''# Подготовка аудио к продакшену: этап2 — 23 октября 2026

Локально подготовлены более тихий добавляемый фон SmartNet и исправление жизненного цикла звука экрана. Клики поверх речи и реальное акустическое эхо не объявляются решёнными. Новые экспериментальные модели и фильтр возврата не подключены к продукту; публикации не было.

## Изменения приложения

1. Ранее проверенный профиль SmartNet подмешивает комфортный фон на12дБ тише, сохраняя прежний порог активности и отдельный от микрофона путь. Его браузерная OfflineAudioContext-проверка остаётся применима: исходник не менялся.
2. `reconcileAssignedTracks()` удалял любой аудиоплеер, если назначение не было microphone. Из-за этого неизменённый screenAudio удалялся и создавался заново при повторном снимке назначений. Условие теперь сравнивает источник назначения с источником существующей дорожки.

Регрессионный тест screenAudio воспроизвёл удаление до исправления. После исправления проверены стабильные назначения микрофона/экрана, замена изменившегося участника/источника и запрет воспроизведения назначенной собственной дорожки. Это реальный дефект аудиомаршрутизации, но его связь с ранее услышанным эхом в разговоре через гарнитуру не установлена.

348 аудиотестов, TypeScript, ESLint изменённых файлов и Vite-сборка прошли. Worker/Worklet основной модели совпадают с проверенным публичным образом; веса v54 не заменены. Патч только четырёх продуктовых файлов: [product-only.patch](product-only.patch). Сборка: `web-build/`; снимки исходников: `source-snapshot/`; полный протокол: [release-readiness.json](release-readiness.json). Другие рабочие изменения не включены в патч.

## Проверка эха

- В обычном SmartNet и fallback запрос `echoCancellation` сохраняется включённым, если он включён в настройках. Это проверка кода/constraints, а не измерение акустической эффективности на ПК друга.
- И клиент, и SFU отсекают собственную дорожку участника. В обычном desktop-воспроизведении и усиленном пути переключение выполняется с взаимным приглушением ветвей. Причина конкретного давнего возврата голоса не подтверждена.
- Специальный reference-фильтр использует реально передаваемый/известный исходящий сигнал, а не личность или тембр. В продукт он не импортирован. Исследовательский replay повторён на27 сохранённых публичных сценах:21 ранее использованная сцена эха/тихой речи и6 отрицательных контролей.
- Все6 контролей без эха остались побайтно точными. На63 широких речевых окнах сырой reference-ступени не выявлено ухудшения полной ошибки относительно необработанного входа. Это не проверка каждого короткого согласного и не оценка полного звонка.
- В одном echo-only окне changing-delay на3–5,5с пик выхода вырос на{echo['summary']['silentInputOutputGrowth'][0]['outputPeakChangeDb']:.3f}дБ, хотя RMS чуть снизился. Следовательно, полного допуска по всем шумовым ограничениям нет.
- Для21 сцены свежий сырой выход совпал отсчёт в отсчёт с архивным. Модель, DSP и guards полной архивной цепочки совпадают по SHA. Сохраняются прежние ограничения полной цепочки и слуховой отзыв о почти неизменном фоновом голосе. Нового браузерного/Opus/акустического испытания это совпадение не заменяет.

Сохранённый Razer-тест показывает фактический AEC-on, но не содержит достаточно измеримого возврата для оценки эффективности. У намеренного диагностического AEC-off было2 канала, у AEC-on1; такое сравнение не сертифицирует подавление. Нового захвата нет. Эхо-прототип нельзя считать готовым к проду по этому replay.

Данные эха: `../voice-echo-recheck-20261023/` (план,27 выходов, результаты, связь с архивом и обезличенные настройки сохранённой гарнитуры).

## Клики после отзыва «разницы нет»

Предыдущий пример помечен NO_AUDIBLE_IMPROVEMENT_REPORTED, а прежний выигрыш одного максимума не засчитан как слуховая польза. Новая4000-шаговая попытка обучалась с локальными спектральными/10мс энергетическими целями и усиленной защитой тихих чистых кадров. Для разрешения коррекции к прежнему детектору добавлена оценка доли компоненты помехи. Это известные16 сцен, а не свежий независимый тест. Личный голос не использовался.

На21 речевом событии медиана изменения RMS парного эффекта добавления шума составила{tail_body['summary']['medianPairedEffectRmsGainDb']:.5f}дБ,90-й процентиль амплитуд по медиане не улучшился. Худшее100мс окно смешанной речи увеличило ошибку на{-worst['errorGainDb']:.2f}дБ. В нём все4800 отсчётов относились к области, добавленной новой самооценкой помехи; там возникло100% положительной добавленной квадратичной ошибки. Это локализация влияния области активации, а не доказательство отдельной причины изменения весов.

Проверено ограничение той же поправки только старым детектором: худшее100мс ухудшение сократилось до{-restricted_body['summary']['worstMixed100ms']['errorGainDb']:.2f}дБ, но медианный выигрыш RMS остался{restricted_body['summary']['medianPairedEffectRmsGainDb']:.5f}дБ, а общий речевой критерий не пройден. Ни один вариант не принят. Новые аудиопримеры как улучшенные не создавались: этот этап не прошёл даже количественные проверки всей области клика и короткой речи.

Парный эффект добавления шума включает нелинейное изменение голоса и не является чистым изолированным кликом. Энергия и процентили — дополнительные исследовательские цели, не гарантия слышимости. Исходные критерии не ослаблялись; новые резервные голоса не израсходованы.

## Граница готовности

Готова проверяемая локальная сборка с двумя ограниченными изменениями. Надёжное подавление кликов поверх речи и подтверждение реального эха в тракте друга остаются открыты. До внедрения нового фильтра нужны сохранение короткой речи, слышимый выигрыш, независимые записи и временной бюджет реального браузерного тракта. Новый микрофонный захват остаётся отложенным по просьбе пользователя. Push, релиза, установки и публикации не было.
'''
(root/'report.md').write_text(report,encoding='utf-8')
print(json.dumps(dict(report=str(root/'report.md'),audioTests=348,preparedProductChanges=record['preparedProductChanges'],echoScenes=27,echoResolved=False,newModelPromoted=False,siteDeployed=False),indent=2))
